import type { RefObject } from 'react';

import type { CommandHandlers } from '../../lib/commandRegistry';
import { argNumber, matchChoice, parseRename, type CommandChoice, type CommandHandler } from '../../lib/commands';
import type { PathwayNotesPlacement } from '../../lib/pathwayFigure';
import type { PathwayTagsDisplay } from '../../lib/pathwayTags';
import { screenName, type ReturnTarget } from '../../lib/pathwayReturns';
import { unstackAllChanges, unstackByVisitChanges, unstackStepsChanges } from '../../lib/pathwayUnstack';
import { clampPathwayZoom, type PathwayView } from '../../lib/pathwayView';
import { candidateCode, candidatePhrase, stepsPhrase, type ReviewNumber } from '../../lib/stepNumbers';
import {
  buildStepCommandPreview,
  bulkDecisionConfirm,
  decisionMeta,
  describeResolvedTargets,
  normalizeStepScope,
  pluralSteps,
  resolveStepTargets,
  type StepScope,
} from '../../lib/stepTargets';
import { track } from '../../lib/usage';
import type { CandidateFrame, CandidateStatus, Pathway, PathwayDetail, PathwayPhase, PathwayScreen, PathwayStep, RunDetail } from '../../types';
import type { PathwayCanvasHandle, PathwayUndoable, PhaseRequest } from './PathwayCanvas';
import { buildPhaseRemove, buildPhaseSave, phaseStepsLabel, type PhaseChange } from './PathwayPhases';

export interface PathwayCommandContext {
  run: RunDetail;
  pathway: Pathway | undefined;
  view: PathwayView;
  setView: (updater: PathwayView | ((current: PathwayView) => PathwayView)) => void;
  setSize: (control: Element, zoom: number | null) => void;
  canvasRef: RefObject<PathwayCanvasHandle | null>;
  updating: boolean;
  hasFigure: boolean;
  hasDetours: boolean;
  /** Whether a step in the pathway has a tag, and one of their dimensions a shorthand. */
  hasTags: boolean;
  hasShorthand: boolean;
  downloading: boolean;
  history: PathwayUndoable[];
  stepNumbers: Map<string, ReviewNumber>;
  candidateIdx: Map<string, number>;
  candidateById: Map<string, CandidateFrame>;
  applyStatusDecision: (steps: CandidateFrame[], status: CandidateStatus, label: string) => Promise<string | { problem: string }>;
  undo: () => Promise<void>;
  onGoToSteps: (candidateId?: string) => void;
  onPlayFromStep: (candidate: CandidateFrame) => void;
  onOpenPhases: (request: PhaseRequest) => void;
  onDownload: (format: 'svg' | 'png') => Promise<boolean | undefined>;
  onDownloadTables: () => Promise<boolean | undefined>;
}

type ScreenPosition = 'first' | 'previous' | 'next' | 'last';
type RowOption = 'automatic' | 'beside' | 'below';
type ReturnInfo = NonNullable<ReturnType<PathwayCanvasHandle['getReturnInfo']>>;

type StackAction =
  | { kind: 'together'; boxes: PathwayScreen[]; steps: CandidateFrame[] }
  | { kind: 'auto'; label: string; steps: CandidateFrame[] }
  | { kind: 'screen'; target: PathwayScreen; label: string; preview: CandidateFrame[] }
  | { problem: string };

type UnstackAction =
  | { mode: 'default' | 'all' | 'visits'; label: string; steps: CandidateFrame[]; heading?: string }
  | { problem: string };

type ReturnAction =
  | { kind: 'none'; info: ReturnInfo }
  | { kind: 'target'; info: ReturnInfo; target: ReturnTarget }
  | { problem: string };

type RowAction = { box: PathwayScreen; choice: RowOption; label: string } | { problem: string };

type NewPhaseAction =
  | { kind: 'open'; label: string; steps: CandidateFrame[]; heading?: string }
  | { kind: 'save'; label: string; steps: CandidateFrame[]; heading?: string; change: PhaseChange }
  | { problem: string };

type RenamePhaseAction = { phase: PathwayPhase; name: string; change: PhaseChange } | { problem: string };
type DeletePhaseAction = { phase: PathwayPhase; change: PhaseChange } | { problem: string };

const onOrToggle = (value: string, now: boolean) => (value ? value === 'on' : !now);

function parseScreenPosition(value: string): ScreenPosition | null {
  const lower = value.trim().toLowerCase();
  if (lower === 'next' || lower === 'first' || lower === 'last') return lower;
  if (lower === 'previous' || lower === 'prev') return 'previous';
  return null;
}

/** What `/set tags` takes, as the display menu calls it. */
const tagsDisplay = (value: string): PathwayTagsDisplay | null =>
  value === 'shorthand' ? 'shorthand' : value === 'only' ? 'names' : value === 'off' ? 'hidden' : null;

/** Command bar handlers for the pathway view, both while empty (accept/reject/reset/undo) and once populated. */
export function pathwayCommands(context: PathwayCommandContext): CommandHandlers {
  const {
    run,
    pathway,
    view,
    setView,
    setSize,
    canvasRef,
    updating,
    hasFigure,
    hasDetours,
    hasTags,
    hasShorthand,
    downloading,
    history,
    stepNumbers,
    candidateIdx,
    candidateById,
    applyStatusDecision,
    undo,
    onGoToSteps,
    onPlayFromStep,
    onOpenPhases,
    onDownload,
    onDownloadTables,
  } = context;

  const leaveOut = !view.countDetours;
  const pathwayStepById = new Map((pathway?.steps ?? []).map((step) => [step.step_id, step]));

  const peekField = <K extends keyof PathwayView>(key: K, next: PathwayView[K]): (() => void) | null => {
    const was = view[key];
    if (was === next) return null;
    setView((current) => ({ ...current, [key]: next }));
    return () => setView((current) => ({ ...current, [key]: was }));
  };

  const stepsOfScreen = (screen: PathwayScreen): PathwayStep[] =>
    screen.visits
      .flatMap((visit) => visit.step_ids)
      .map((id) => pathwayStepById.get(id))
      .filter((step): step is PathwayStep => Boolean(step));

  const candidatesOfPathwaySteps = (steps: PathwayStep[]): CandidateFrame[] =>
    steps
      .map((step) => candidateById.get(step.source_candidate_id))
      .filter((candidate): candidate is CandidateFrame => Boolean(candidate));

  const candidatesOfScreen = (screen: PathwayScreen): CandidateFrame[] => candidatesOfPathwaySteps(stepsOfScreen(screen));

  const candidatesOfPhase = (phase: PathwayPhase): CandidateFrame[] =>
    pathway
      ? candidatesOfPathwaySteps(
          pathway.steps.filter((step) => step.step_index >= phase.first_step_index && step.step_index <= phase.last_step_index),
        )
      : [];

  const previewSteps = (steps: CandidateFrame[], heading?: string) =>
    buildStepCommandPreview(steps, {
      candidates: run.candidates,
      acceptedSteps: run.accepted_steps,
      pathway,
      numbers: stepNumbers,
      heading,
    });

  const selectedFirstCandidate = (): CandidateFrame | null => {
    const firstId = canvasRef.current?.getSelection().candidateIds[0];
    return firstId ? candidateById.get(firstId) ?? null : null;
  };

  const selectionSummary = (): { steps: CandidateFrame[]; label: string } | null => {
    const sel = canvasRef.current?.getSelection();
    if (!sel || !sel.candidateIds.length) return null;
    const steps = sel.candidateIds
      .map((id) => candidateById.get(id))
      .filter((step): step is CandidateFrame => Boolean(step));
    if (!steps.length) return null;
    const cands = candidatePhrase(
      steps.map((step) => candidateIdx.get(step.id)).filter((value): value is number => value !== undefined),
    );
    if (sel.kind === 'boxes' && sel.boxes.length === 1) {
      const box = sel.boxes[0];
      const countPart = steps.length === 1 ? (stepNumbers.get(steps[0].id)?.name ?? '1 step') : pluralSteps(steps.length);
      return { steps, label: `${screenName(box)}: ${countPart}${cands ? ` (${cands})` : ''}` };
    }
    if (sel.kind === 'boxes' && sel.boxes.length > 1) {
      return { steps, label: `${sel.boxes.length} selected screens (${pluralSteps(steps.length)})` };
    }
    if (steps.length === 1) {
      const name = stepNumbers.get(steps[0].id)?.name ?? `candidate ${steps[0].detector_index}`;
      return { steps, label: cands ? `${name} (${cands})` : name };
    }
    return { steps, label: `the ${pluralSteps(steps.length, 'selected')}${cands ? ` (${cands})` : ''}` };
  };

  const resolvePathwayDecision = (
    arg: string,
  ): { steps: CandidateFrame[]; scope: StepScope | null; label: string } | { problem: string } => {
    if (!arg.trim()) {
      const sel = selectionSummary();
      return sel
        ? { steps: sel.steps, scope: null, label: sel.label }
        : { problem: 'select a box or step, or give a number (e.g. s5, 12, c14, all)' };
    }
    const scope = normalizeStepScope(arg);
    if (scope) {
      if (scope === 'all') {
        return run.candidates.length
          ? { steps: run.candidates, scope, label: `all ${pluralSteps(run.candidates.length)}` }
          : { problem: 'this run has no steps' };
      }
      if (scope === 'shown') {
        const shown = run.candidates.filter((step) => step.status === 'accepted');
        return shown.length
          ? { steps: shown, scope: 'accepted', label: pluralSteps(shown.length, 'accepted') }
          : { problem: 'there are no accepted steps in the pathway' };
      }
      if (scope === 'selected') {
        const sel = selectionSummary();
        return sel ? { steps: sel.steps, scope, label: sel.label } : { problem: 'no box or step is selected' };
      }
      const matching = run.candidates.filter((step) => step.status === scope);
      if (!matching.length) {
        const emptyLabel = scope === 'pending' ? 'undecided' : scope;
        return { problem: `there are no ${emptyLabel} steps` };
      }
      const adjective = scope === 'pending' ? 'undecided' : scope;
      return { steps: matching, scope, label: pluralSteps(matching.length, adjective) };
    }
    const resolved = resolveStepTargets(arg, {
      candidates: run.candidates,
      acceptedSteps: run.accepted_steps,
      pathway,
      preferPathStep: leaveOut,
      numbers: stepNumbers,
    });
    if ('problem' in resolved) return resolved;
    return {
      steps: resolved.steps,
      scope: null,
      label: describeResolvedTargets(resolved, run.candidates, stepNumbers),
    };
  };

  const pathwayDecisionChoices = (status: CandidateStatus): CommandChoice[] => {
    const { verb, doneWord } = decisionMeta(status);
    const all = run.candidates;
    const pendingCount = all.filter((step) => step.status === 'pending').length;
    const acceptedCount = all.filter((step) => step.status === 'accepted').length;
    const rejectedCount = all.filter((step) => step.status === 'rejected').length;
    const sel = selectionSummary();
    const allChanging = all.filter((step) => step.status !== status).length;
    const allNote = !all.length
      ? 'no steps'
      : !allChanging
        ? `all ${all.length} already ${doneWord}`
        : `${all.length} steps in run (${allChanging} to ${verb})`;
    const choices: CommandChoice[] = [{ value: 'all', note: allNote }];
    if (status !== 'pending') {
      choices.push({ value: 'pending', note: pendingCount ? `${pendingCount} undecided` : 'none undecided' });
    }
    if (status !== 'accepted') {
      choices.push({ value: 'accepted', note: acceptedCount ? `${acceptedCount} accepted` : 'none accepted' });
    }
    if (status !== 'rejected') {
      choices.push({ value: 'rejected', note: rejectedCount ? `${rejectedCount} rejected` : 'none rejected' });
    }
    if (sel && status !== 'accepted') {
      choices.push({ value: 'selected', note: sel.label });
    } else {
      choices.push({ value: 'selected', note: 'nothing selected', suggest: false });
    }
    return choices;
  };

  const pathwayDecisionHandler = (status: CandidateStatus): CommandHandler => {
    const { verb, doneWord } = decisionMeta(status);
    return {
      choices: () => pathwayDecisionChoices(status),
      check: (arg) => {
        if (updating) return 'a pathway update is in progress';
        const found = resolvePathwayDecision(arg);
        return 'problem' in found ? found.problem : null;
      },
      describe: (arg) => {
        const found = resolvePathwayDecision(arg);
        if ('problem' in found) return null;
        const { steps, scope, label } = found;
        if (!scope && steps.length === 1) return label;
        const changing = steps.filter((step) => step.status !== status).length;
        const already = steps.length - changing;
        if (!changing) return `${label} (already ${doneWord})`;
        return already ? `${label} (${changing} to ${verb}, ${already} already ${doneWord})` : `${label} (${changing} to ${verb})`;
      },
      preview: (arg) => {
        const found = resolvePathwayDecision(arg);
        if ('problem' in found) return null;
        const changing = found.steps.filter((step) => step.status !== status);
        const shown = changing.length ? changing : found.steps;
        return previewSteps(shown, found.steps.length > 1 ? found.label : undefined);
      },
      confirm: (arg) => {
        const found = resolvePathwayDecision(arg);
        if ('problem' in found) return null;
        return bulkDecisionConfirm(status, found.steps, found.scope);
      },
      run: (arg) => {
        const found = resolvePathwayDecision(arg);
        return 'problem' in found ? found : applyStatusDecision(found.steps, status, found.label);
      },
    };
  };

  const sharedDecisionCommands: CommandHandlers = {
    accept: pathwayDecisionHandler('accepted'),
    reject: pathwayDecisionHandler('rejected'),
    reset: pathwayDecisionHandler('pending'),
    undo: {
      check: () => (!history.length ? 'nothing to undo' : updating ? 'a pathway change is in progress' : null),
      describe: () => (history.length ? history[history.length - 1].label : null),
      run: async () => {
        const entry = history[history.length - 1];
        if (!entry) return;
        await undo();
        return `undone: ${entry.label}`;
      },
    },
  };

  // Without an accepted step there is nothing to draw or list: say so, instead of leaving the command unknown here.
  const noFigure = run.accepted_steps.length === 0 ? 'accept at least one step first' : 'the pathway is still loading';

  if (run.accepted_steps.length === 0) {
    return {
      ...sharedDecisionCommands,
      download: { check: () => noFigure, run: () => ({ problem: noFigure }) },
    };
  }

  const relativeScreen = (screens: PathwayScreen[], position: ScreenPosition): { screen: PathwayScreen } | { problem: string } => {
    if (!screens.length) return { problem: 'no screens in the pathway' };
    const sel = canvasRef.current?.getSelection();
    const currentScreen = sel?.boxes[0] ?? (sel?.steps[0] ? screens.find((s) => s.id === sel.steps[0].screen_id) : undefined);
    const at = currentScreen ? screens.findIndex((s) => s.id === currentScreen.id) : -1;
    const index =
      position === 'first'
        ? 0
        : position === 'last'
          ? screens.length - 1
          : position === 'next'
            ? at < 0
              ? 0
              : at + 1
            : at < 0
              ? screens.length - 1
              : at - 1;
    const target = screens[index];
    if (!target) return { problem: position === 'next' ? 'this is the last screen' : 'this is the first screen' };
    return { screen: target };
  };

  const resolveSinglePathwayTarget = (value: string, requireAccepted = true) => {
    const found = resolveStepTargets(
      value,
      {
        candidates: run.candidates,
        acceptedSteps: run.accepted_steps,
        pathway,
        preferPathStep: leaveOut,
        numbers: stepNumbers,
      },
      { single: true, allowScreenInSingle: true },
    );
    if ('problem' in found) return found;
    const first = found.steps[0];
    if (!first) return { problem: 'no matching step found' };
    if (requireAccepted && first.status !== 'accepted') {
      const idx = candidateIdx.get(first.id);
      const code = idx !== undefined ? candidateCode(idx) : '';
      return {
        problem: `${stepNumbers.get(first.id)?.name ?? 'step'} is ${first.status === 'pending' ? 'undecided' : first.status}${code ? `, use /accept ${code} to add it` : ''}`,
      };
    }
    return found;
  };

  const resolvePlayTarget = (value: string): CandidateFrame | { problem: string } => {
    if (!value.trim()) return selectedFirstCandidate() ?? { problem: 'select a box or step first' };
    const found = resolveSinglePathwayTarget(value, false);
    if ('problem' in found) return found;
    return found.steps[0] ?? { problem: 'no matching step found' };
  };

  const resolveStackAction = (value: string): StackAction => {
    if (!pathway) return { problem: 'the pathway is still loading' };
    const sel = canvasRef.current?.getSelection();
    if (!sel || (!sel.boxes.length && !sel.steps.length)) return { problem: 'select a box or step first' };
    const lower = value.trim().toLowerCase();
    if (lower === 'together') {
      if (sel.kind !== 'boxes' || sel.boxes.length < 2) return { problem: 'select two or more boxes to stack them together' };
      return { kind: 'together', boxes: sel.boxes, steps: candidatesOfPathwaySteps(sel.steps) };
    }
    if (lower === 'auto' || lower === 'automatic') {
      if (sel.kind === 'boxes' && sel.boxes.length > 1) return { problem: 'select one box or step for automatic stacking' };
      if (sel.kind === 'boxes' && sel.boxes.length === 1) {
        const box = sel.boxes[0];
        const hasOverride = sel.candidateIds.some((id) => Boolean(candidateById.get(id)?.screen_link));
        if (!hasOverride) return { problem: `${screenName(box)} is already stacked automatically` };
        return { kind: 'auto', label: `stack ${screenName(box)} automatically`, steps: candidatesOfScreen(box) };
      }
      const first = candidateById.get(sel.steps[0].source_candidate_id);
      if (!first?.screen_link) return { problem: `${stepsPhrase(sel.steps, leaveOut)} is already stacked automatically` };
      return { kind: 'auto', label: `stack ${stepsPhrase(sel.steps, leaveOut)} automatically`, steps: candidatesOfPathwaySteps(sel.steps) };
    }
    if (sel.kind === 'boxes' && sel.boxes.length > 1) {
      return { problem: 'select one box or step to stack onto another, or use /stack together' };
    }
    const found = resolveSinglePathwayTarget(value);
    if ('problem' in found) return found;
    const targetScreen =
      found.screens[0] ??
      (() => {
        const pStep = pathway.steps.find((step) => step.source_candidate_id === found.steps[0].id);
        return pStep ? pathway.screens.find((screen) => screen.id === pStep.screen_id) : undefined;
      })();
    if (!targetScreen) return { problem: 'that step is not on the pathway canvas' };
    if (sel.kind === 'boxes' && sel.boxes[0].id === targetScreen.id) {
      return { problem: `${screenName(sel.boxes[0])} is already that screen` };
    }
    if (sel.kind === 'step' && sel.steps[0].screen_id === targetScreen.id) {
      return { problem: `${stepsPhrase(sel.steps, leaveOut)} is already on ${screenName(targetScreen)}` };
    }
    const label =
      sel.kind === 'boxes'
        ? `stack ${screenName(sel.boxes[0])} onto ${screenName(targetScreen)}`
        : `put ${stepsPhrase(sel.steps, leaveOut)} on ${screenName(targetScreen)}`;
    const sourceCand = selectedFirstCandidate();
    const targetCand = candidatesOfScreen(targetScreen)[0] ?? found.steps[0];
    const preview = [sourceCand, targetCand].filter((item): item is CandidateFrame => Boolean(item));
    return { kind: 'screen', target: targetScreen, label, preview };
  };

  const resolveUnstackAction = (value: string): UnstackAction => {
    if (!pathway) return { problem: 'the pathway is still loading' };
    const sel = canvasRef.current?.getSelection();
    if (!sel || (!sel.boxes.length && !sel.steps.length)) return { problem: 'select a box or step first' };
    if (sel.kind === 'boxes' && sel.boxes.length > 1) return { problem: 'select one box or step to unstack' };
    const lower = value.trim().toLowerCase();
    const mode = !lower ? 'default' : lower === 'all' ? 'all' : lower === 'visits' ? 'visits' : null;
    if (!mode) return { problem: 'use /unstack, /unstack all, or /unstack visits' };
    const box = sel.kind === 'boxes' ? sel.boxes[0] : pathway.screens.find((screen) => screen.id === sel.steps[0].screen_id);
    const boxSteps = box ? stepsOfScreen(box) : [];
    if (!box || boxSteps.length <= 1) return { problem: 'nothing is stacked here' };
    if (mode === 'visits') {
      if (box.visits.length <= 1) return { problem: `${screenName(box)} has only one visit` };
      if (boxSteps.length <= box.visits.length) return { problem: 'each visit is already a single step, use /unstack all' };
      if (!unstackByVisitChanges(box, pathwayStepById, candidateById).length) return { problem: 'nothing is stacked here' };
      return {
        mode: 'visits',
        label: `unstack ${screenName(box)} into ${box.visits.length} visits`,
        steps: candidatesOfPathwaySteps(boxSteps),
        heading: screenName(box),
      };
    }
    if (sel.kind === 'step' && mode === 'default') {
      if (sel.steps.length < boxSteps.length && !unstackStepsChanges(sel.steps, boxSteps, candidateById).length) {
        return { problem: 'nothing is stacked here' };
      }
      return {
        mode: 'default',
        label: `give ${stepsPhrase(sel.steps, leaveOut)} a screen of its own`,
        steps: candidatesOfPathwaySteps(sel.steps),
      };
    }
    if (!unstackAllChanges(boxSteps, candidateById).length) return { problem: 'nothing is stacked here' };
    return {
      mode: 'all',
      label: `unstack all ${boxSteps.length} steps of ${screenName(box)}`,
      steps: candidatesOfPathwaySteps(boxSteps),
      heading: screenName(box),
    };
  };

  const resolveReturnAction = (value: string): ReturnAction => {
    if (!pathway) return { problem: 'the pathway is still loading' };
    const info = canvasRef.current?.getReturnInfo();
    if (!info) return { problem: 'select one box or step first' };
    if (!info.targets.length) return { problem: 'no earlier screen to return to' };
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    if (lower === 'none' || lower === 'no return') {
      if (!info.said) return { problem: 'no return is set here' };
      return { kind: 'none', info };
    }
    const screenNum = /^(?:s|screen\s*)?(\d+)$/i.exec(lower);
    if (screenNum) {
      const index = Number(screenNum[1]);
      const screen = pathway.screens.find((item) => item.index === index);
      if (!screen) return { problem: `there is no Screen ${index}` };
      const imageStep = pathwayStepById.get(screen.image_step_id);
      const match = imageStep ? info.targets.find((target) => target.id === imageStep.source_candidate_id) : undefined;
      if (!match) return { problem: `Screen ${index} is not an earlier screen` };
      if (match.current) return { problem: `${info.what} already returns to ${match.name}` };
      return { kind: 'target', info, target: match };
    }
    const exact = info.targets.find((item) => item.label.toLowerCase() === lower || item.name.toLowerCase() === lower);
    const matchedLabel = exact ? exact.label : matchChoice(trimmed, info.targets.map((item) => item.label));
    const target = exact ?? info.targets.find((item) => item.label === matchedLabel);
    if (!target) return { problem: `no earlier screen matches ${trimmed}` };
    if (target.current) return { problem: `${info.what} already returns to ${target.name}` };
    return { kind: 'target', info, target };
  };

  const selectedRowContext = () => {
    if (!pathway) return null;
    const sel = canvasRef.current?.getSelection();
    if (!sel || sel.kind !== 'boxes' || sel.boxes.length !== 1) return null;
    const box = sel.boxes[0];
    const parent = pathway.screens.find((screen) => screen.id === box.reached_from) ?? null;
    const raw = box.row_choice ?? 'automatic';
    const current: RowOption = raw === 'continue' ? 'beside' : raw;
    return { box, parent, current };
  };

  const resolveRowAction = (value: string): RowAction => {
    const ctx = selectedRowContext();
    if (!ctx) return { problem: 'select one box first' };
    if (!ctx.parent) return { problem: `${screenName(ctx.box)} has no screen before it` };
    const lower = value.trim().toLowerCase();
    const choice: RowOption | null = lower === 'automatic' || lower === 'beside' || lower === 'below' ? lower : null;
    if (!choice) return { problem: 'choose automatic, beside or below' };
    if (ctx.current === choice) {
      return {
        problem: `${screenName(ctx.box)} is already ${choice === 'below' ? 'on a row below' : choice === 'beside' ? `next to Screen ${ctx.parent.index}` : 'on its automatic row'}`,
      };
    }
    const label =
      choice === 'below'
        ? `move ${screenName(ctx.box)} to a row below`
        : choice === 'beside'
          ? `move ${screenName(ctx.box)} next to Screen ${ctx.parent.index}`
          : `move ${screenName(ctx.box)} back to its automatic row`;
    return { box: ctx.box, choice, label };
  };

  const selectedPhase = (): PathwayPhase | undefined => {
    if (!pathway) return undefined;
    const sel = canvasRef.current?.getSelection();
    if (!sel) return undefined;
    const firstStep =
      sel.kind === 'boxes' && sel.boxes.length === 1
        ? stepsOfScreen(sel.boxes[0])[0]
        : sel.kind === 'step'
          ? sel.steps[0]
          : undefined;
    if (!firstStep) return undefined;
    return (pathway.phases ?? []).find(
      (phase) => firstStep.step_index >= phase.first_step_index && firstStep.step_index <= phase.last_step_index,
    );
  };

  const phaseChoices = (): CommandChoice[] => {
    if (!pathway) return [];
    const list = pathway.phases ?? [];
    const counts = new Map<string, number>();
    for (const phase of list) counts.set(phase.name.toLowerCase(), (counts.get(phase.name.toLowerCase()) ?? 0) + 1);
    return list.map((phase) => {
      const duplicates = counts.get(phase.name.toLowerCase()) ?? 0;
      const note =
        duplicates > 1
          ? `${duplicates} phases with this name, select one`
          : phaseStepsLabel(pathway.steps, phase.first_step_index, phase.last_step_index, leaveOut);
      return { value: phase.name, note };
    });
  };

  const resolvePhaseByName = (query: string): PathwayPhase | { problem: string } => {
    const list = pathway?.phases ?? [];
    if (!list.length) return { problem: 'there are no phases yet' };
    const trimmed = query.trim();
    const lower = trimmed.toLowerCase();
    const selected = selectedPhase();
    const pick = (matches: PathwayPhase[]): PathwayPhase | { problem: string } | null => {
      if (!matches.length) return null;
      if (matches.length === 1) return matches[0];
      const sameName = matches.every((phase) => phase.name.toLowerCase() === matches[0].name.toLowerCase());
      if (sameName && selected && matches.includes(selected)) return selected;
      return {
        problem: sameName
          ? `more than one phase is called ${matches[0].name}, select one in the pathway`
          : `several phases match ${trimmed}`,
      };
    };
    return (
      pick(list.filter((phase) => phase.name.toLowerCase() === lower)) ??
      pick(list.filter((phase) => phase.name.toLowerCase().startsWith(lower))) ??
      pick(list.filter((phase) => phase.name.toLowerCase().includes(lower))) ?? {
        problem: `there is no phase called ${trimmed}`,
      }
    );
  };

  const resolvePhaseTarget = (value: string): PathwayPhase | { problem: string } => {
    const list = pathway?.phases ?? [];
    if (!list.length) return { problem: 'there are no phases yet' };
    if (!value.trim()) {
      return selectedPhase() ?? { problem: 'select a box in a phase, or give a phase name' };
    }
    return resolvePhaseByName(value);
  };

  const resolveNewPhase = (value: string): NewPhaseAction => {
    if (!pathway || !pathway.steps.length) return { problem: 'no steps in the pathway' };
    const trimmed = value.trim();
    const sel = canvasRef.current?.getSelection();
    if (!trimmed) {
      if (sel && sel.steps.length) {
        const numbers = sel.steps.map((step) => step.step_index);
        const stretch = phaseStepsLabel(pathway.steps, Math.min(...numbers), Math.max(...numbers), leaveOut);
        return {
          kind: 'open',
          label: `open phases on ${stretch}`,
          steps: candidatesOfPathwaySteps(sel.steps),
          heading: sel.steps.length > 1 ? stretch : undefined,
        };
      }
      return { kind: 'open', label: 'open phases to add a phase', steps: [] };
    }
    if (!sel || !sel.steps.length) return { problem: 'select a box or step first, or leave the name out to open the phases panel' };
    if (trimmed.length > 80) return { problem: 'phase name is at most 80 characters' };
    const numbers = sel.steps.map((step) => step.step_index);
    const from = Math.min(...numbers);
    const to = Math.max(...numbers);
    const change = buildPhaseSave(pathway.steps, { name: trimmed, from, to }, leaveOut);
    if (!change) return { problem: 'could not find the selected steps' };
    const stretch = phaseStepsLabel(pathway.steps, from, to, leaveOut);
    return {
      kind: 'save',
      label: `name ${stretch} ${trimmed}`,
      steps: candidatesOfPathwaySteps(sel.steps),
      heading: sel.steps.length > 1 ? stretch : undefined,
      change,
    };
  };

  const resolveRenamePhase = (value: string): RenamePhaseAction => {
    if (!pathway) return { problem: 'the pathway is still loading' };
    const list = pathway.phases ?? [];
    if (!list.length) return { problem: 'there are no phases yet' };
    const exactMatch = (which: string) => list.some((phase) => phase.name.toLowerCase() === which.toLowerCase());
    const prefixMatch = (which: string) => list.some((phase) => phase.name.toLowerCase().startsWith(which.toLowerCase()));
    const exactParsed = parseRename(value, exactMatch);
    const parsed = exactParsed.which !== null ? exactParsed : parseRename(value, prefixMatch);
    const phase =
      parsed.which !== null
        ? resolvePhaseByName(parsed.which)
        : (selectedPhase() ?? { problem: 'select a box in a phase, or write ‹phase› to ‹name›' });
    if ('problem' in phase) return phase;
    const name = parsed.name.trim();
    if (!name) return { problem: 'give a new name for the phase' };
    if (name.length > 80) return { problem: 'phase name is at most 80 characters' };
    if (name === phase.name) return { problem: `phase ${phase.name} already has that name` };
    const change = buildPhaseSave(
      pathway.steps,
      { name, from: phase.first_step_index, to: phase.last_step_index, replacing: phase },
      leaveOut,
    );
    if (!change) return { problem: 'could not find the steps of that phase' };
    return { phase, name, change };
  };

  const resolveDeletePhase = (value: string): DeletePhaseAction => {
    if (!pathway) return { problem: 'the pathway is still loading' };
    const found = resolvePhaseTarget(value);
    if ('problem' in found) return found;
    const change = buildPhaseRemove(pathway.steps, found);
    if (!change) return { problem: 'could not find the steps of that phase' };
    return { phase: found, change };
  };

  const stepHandler: CommandHandler | undefined = pathway
    ? {
        choices: () => {
          const screens = pathway.screens;
          const next = relativeScreen(screens, 'next');
          const prev = relativeScreen(screens, 'previous');
          const first = relativeScreen(screens, 'first');
          const last = relativeScreen(screens, 'last');
          return [
            { value: 'next', note: 'screen' in next ? screenName(next.screen) : 'at the last screen' },
            { value: 'previous', note: 'screen' in prev ? screenName(prev.screen) : 'at the first screen' },
            { value: 'prev', note: 'screen' in prev ? screenName(prev.screen) : 'at the first screen', suggest: false },
            { value: 'first', note: 'screen' in first ? screenName(first.screen) : 'no screens' },
            { value: 'last', note: 'screen' in last ? screenName(last.screen) : 'no screens' },
            { value: 'start', suggest: false },
          ];
        },
        check: (value) => {
          const position = parseScreenPosition(value);
          if (position) {
            const found = relativeScreen(pathway.screens, position);
            return 'problem' in found ? found.problem : null;
          }
          if (value.trim().toLowerCase() === 'pending') return 'undecided steps are in /open steps, or use /accept pending here';
          const found = resolveSinglePathwayTarget(value);
          return 'problem' in found ? found.problem : null;
        },
        describe: (value) => {
          const position = parseScreenPosition(value);
          if (position) {
            const found = relativeScreen(pathway.screens, position);
            return 'screen' in found ? screenName(found.screen) : null;
          }
          const found = resolveSinglePathwayTarget(value, false);
          return 'problem' in found ? null : describeResolvedTargets(found, run.candidates, stepNumbers);
        },
        preview: (value) => {
          if (!value.trim()) return null;
          const position = parseScreenPosition(value);
          if (position) {
            const found = relativeScreen(pathway.screens, position);
            if ('problem' in found) return null;
            const targetSteps = candidatesOfScreen(found.screen);
            return previewSteps(targetSteps, targetSteps.length > 1 ? screenName(found.screen) : undefined);
          }
          const found = resolveSinglePathwayTarget(value, false);
          if ('problem' in found) return null;
          return previewSteps(
            found.steps,
            found.steps.length > 1 ? describeResolvedTargets(found, run.candidates, stepNumbers) : undefined,
          );
        },
        run: (value) => {
          const position = parseScreenPosition(value);
          if (position) {
            const moved = canvasRef.current?.selectScreenStep(position);
            return !moved ? { problem: 'the pathway is still loading' } : 'problem' in moved ? moved : screenName(moved);
          }
          const found = resolveSinglePathwayTarget(value);
          if ('problem' in found) return found;
          const jumped = canvasRef.current?.jumpToCandidate(found.steps[0].id, found.onlyScreens ? 'screen' : 'step');
          if (!jumped) return { problem: 'that step is not on the pathway canvas' };
          return describeResolvedTargets(found, run.candidates, stepNumbers);
        },
      }
    : undefined;

  const fixedStep = (position: 'next' | 'previous'): CommandHandler | undefined =>
    stepHandler
      ? {
          check: () => stepHandler.check?.(position) ?? null,
          describe: () => stepHandler.describe?.(position) ?? null,
          preview: () => stepHandler.preview?.(position) ?? null,
          run: () => stepHandler.run(position),
        }
      : undefined;

  return {
    ...sharedDecisionCommands,
    step: stepHandler,
    nextstep: fixedStep('next'),
    prevstep: fixedStep('previous'),
    same: pathway
      ? {
          choices: () => {
            const sel = canvasRef.current?.getSelection();
            if (sel?.kind === 'boxes' && sel.boxes.length > 1) {
              return [
                { value: 'together', note: `stack these ${sel.boxes.length} boxes together` },
                { value: 'auto', note: 'automatic stacking', suggest: false },
                { value: 'automatic', note: 'automatic stacking', suggest: false },
              ];
            }
            const hasOverride =
              sel?.kind === 'boxes' && sel.boxes.length === 1
                ? sel.candidateIds.some((id) => Boolean(candidateById.get(id)?.screen_link))
                : sel?.kind === 'step' && sel.steps.length > 0
                  ? Boolean(candidateById.get(sel.steps[0].source_candidate_id)?.screen_link)
                  : false;
            return [
              { value: 'auto', note: hasOverride ? 'automatic stacking' : 'already automatic' },
              { value: 'automatic', note: 'automatic stacking', suggest: false },
              { value: 'together', note: 'select two or more boxes', suggest: false },
            ];
          },
          check: (value) => {
            if (updating) return 'a pathway update is in progress';
            const action = resolveStackAction(value);
            return 'problem' in action ? action.problem : null;
          },
          describe: (value) => {
            const action = resolveStackAction(value);
            if ('problem' in action) return null;
            return action.kind === 'together' ? `stack ${action.boxes.length} boxes together` : action.label;
          },
          preview: (value) => {
            const action = resolveStackAction(value);
            if ('problem' in action) return null;
            if (action.kind === 'together') return previewSteps(action.steps, `stack ${action.boxes.length} boxes together`);
            if (action.kind === 'auto') return previewSteps(action.steps);
            return previewSteps(action.preview, action.label);
          },
          run: (value) => {
            const action = resolveStackAction(value);
            if ('problem' in action) return action;
            return canvasRef.current?.stackSelected(action.kind === 'screen' ? action.target : action.kind);
          },
        }
      : undefined,
    newscreen: pathway
      ? {
          choices: () => {
            const sel = canvasRef.current?.getSelection();
            if (sel?.kind === 'boxes' && sel.boxes.length === 1) {
              const box = sel.boxes[0];
              const steps = stepsOfScreen(box);
              const byVisit = box.visits.length > 1 && steps.length > box.visits.length;
              return [
                { value: 'all', note: steps.length > 1 ? `all ${steps.length} steps of ${screenName(box)}` : 'nothing is stacked here' },
                byVisit
                  ? { value: 'visits', note: `${box.visits.length} visits of ${screenName(box)}` }
                  : { value: 'visits', note: 'not available here', suggest: false },
              ];
            }
            if (sel?.kind === 'step' && sel.steps.length) {
              const own = pathway.screens.find((screen) => screen.id === sel.steps[0].screen_id);
              const steps = own ? stepsOfScreen(own) : [];
              return [
                { value: 'all', note: own && steps.length > 1 ? `all ${steps.length} steps of ${screenName(own)}` : 'nothing is stacked here' },
                { value: 'visits', note: 'not available here', suggest: false },
              ];
            }
            return [
              { value: 'all', note: 'all steps of the selected box' },
              { value: 'visits', note: 'by visit', suggest: false },
            ];
          },
          check: (value) => {
            if (updating) return 'a pathway update is in progress';
            const action = resolveUnstackAction(value);
            return 'problem' in action ? action.problem : null;
          },
          describe: (value) => {
            const action = resolveUnstackAction(value);
            return 'problem' in action ? null : action.label;
          },
          preview: (value) => {
            const action = resolveUnstackAction(value);
            return 'problem' in action ? null : previewSteps(action.steps, action.steps.length > 1 ? action.heading : undefined);
          },
          run: (value) => {
            const action = resolveUnstackAction(value);
            return 'problem' in action ? action : canvasRef.current?.unstackSelected(action.mode);
          },
        }
      : undefined,
    editsteps: pathway
      ? {
          check: () => {
            const sel = canvasRef.current?.getSelection();
            if (!sel || !sel.kind) return 'select one stacked box first';
            if (sel.kind === 'step') return 'already editing a step';
            if (sel.boxes.length !== 1) return 'select one stacked box first';
            if (stepsOfScreen(sel.boxes[0]).length <= 1) return `${screenName(sel.boxes[0])} has only one step`;
            return null;
          },
          describe: () => {
            const sel = canvasRef.current?.getSelection();
            if (sel?.kind !== 'boxes' || sel.boxes.length !== 1) return null;
            const steps = stepsOfScreen(sel.boxes[0]);
            return steps.length > 1 ? `edit the ${steps.length} steps of ${screenName(sel.boxes[0])}` : null;
          },
          preview: () => {
            const sel = canvasRef.current?.getSelection();
            if (sel?.kind !== 'boxes' || sel.boxes.length !== 1) return null;
            const steps = candidatesOfScreen(sel.boxes[0]);
            return steps.length > 1 ? previewSteps(steps, screenName(sel.boxes[0])) : null;
          },
          run: () => canvasRef.current?.editStepsSelected(),
        }
      : undefined,
    returnto: pathway
      ? {
          choices: () => {
            const info = canvasRef.current?.getReturnInfo();
            if (!info || !info.targets.length) return [];
            const items: CommandChoice[] = info.targets.map((target) => ({ value: target.label, note: target.name }));
            if (info.said) items.unshift({ value: 'none', note: 'take the return away' });
            else items.push({ value: 'none', note: 'no return is set', suggest: false });
            return items;
          },
          current: () => {
            const info = canvasRef.current?.getReturnInfo();
            return info?.targets.find((target) => target.current)?.label ?? null;
          },
          check: (value) => {
            if (updating) return 'a pathway update is in progress';
            const action = resolveReturnAction(value);
            return 'problem' in action ? action.problem : null;
          },
          describe: (value) => {
            const action = resolveReturnAction(value);
            if ('problem' in action) return null;
            return action.kind === 'none'
              ? `take the return from ${action.info.what} away`
              : `${action.info.what} returns to ${action.target.name}`;
          },
          preview: (value) => {
            const action = resolveReturnAction(value);
            if ('problem' in action) return null;
            const fromCand = candidateById.get(action.info.step.source_candidate_id);
            if (action.kind === 'none') return fromCand ? previewSteps([fromCand]) : null;
            const toCand = candidateById.get(action.target.id);
            const items = [fromCand, toCand].filter((item): item is CandidateFrame => Boolean(item));
            return previewSteps(items, `${action.info.what} to ${action.target.name}`);
          },
          run: (value) => {
            const action = resolveReturnAction(value);
            if ('problem' in action) return action;
            return canvasRef.current?.setReturnSelected(action.kind === 'none' ? 'none' : action.target);
          },
        }
      : undefined,
    row: pathway
      ? {
          choices: () => {
            const ctx = selectedRowContext();
            return [
              { value: 'automatic', note: 'where the layout puts it' },
              { value: 'beside', note: ctx?.parent ? `next to Screen ${ctx.parent.index}` : 'next to its previous screen' },
              { value: 'below', note: 'on a row below' },
            ];
          },
          current: () => {
            const ctx = selectedRowContext();
            return ctx?.parent ? ctx.current : null;
          },
          check: (value) => {
            if (updating) return 'a pathway update is in progress';
            const action = resolveRowAction(value);
            return 'problem' in action ? action.problem : null;
          },
          describe: (value) => {
            const action = resolveRowAction(value);
            return 'problem' in action ? null : action.label;
          },
          preview: (value) => {
            const action = resolveRowAction(value);
            if ('problem' in action) return null;
            const steps = candidatesOfScreen(action.box);
            return previewSteps(steps, steps.length > 1 ? screenName(action.box) : undefined);
          },
          run: (value) => {
            const action = resolveRowAction(value);
            return 'problem' in action ? action : canvasRef.current?.setRowSelected(action.choice);
          },
        }
      : undefined,
    newphase: pathway
      ? {
          check: (value) => {
            if (value.trim() && updating) return 'a pathway update is in progress';
            const action = resolveNewPhase(value);
            return 'problem' in action ? action.problem : null;
          },
          describe: (value) => {
            const action = resolveNewPhase(value);
            return 'problem' in action ? null : action.label;
          },
          preview: (value) => {
            const action = resolveNewPhase(value);
            return 'problem' in action || !action.steps.length ? null : previewSteps(action.steps, action.heading);
          },
          run: (value) => {
            const action = resolveNewPhase(value);
            if ('problem' in action) return action;
            if (action.kind === 'open') {
              canvasRef.current?.openNewPhase();
              return 'opened phases';
            }
            return canvasRef.current?.applyPhaseChange(action.change);
          },
        }
      : undefined,
    editphase: pathway
      ? {
          choices: phaseChoices,
          check: (value) => {
            const found = resolvePhaseTarget(value);
            return 'problem' in found ? found.problem : null;
          },
          describe: (value) => {
            const found = resolvePhaseTarget(value);
            if ('problem' in found) return null;
            return `edit phase ${found.name} (${phaseStepsLabel(pathway.steps, found.first_step_index, found.last_step_index, leaveOut)})`;
          },
          preview: (value) => {
            const found = resolvePhaseTarget(value);
            return 'problem' in found ? null : previewSteps(candidatesOfPhase(found), found.name);
          },
          run: (value) => {
            const found = resolvePhaseTarget(value);
            if ('problem' in found) return found;
            canvasRef.current?.openPhase(found);
            return `editing phase ${found.name}`;
          },
        }
      : undefined,
    renamephase: pathway
      ? {
          current: () => selectedPhase()?.name ?? null,
          check: (value) => {
            if (updating) return 'a pathway update is in progress';
            const found = resolveRenamePhase(value);
            return 'problem' in found ? found.problem : null;
          },
          describe: (value) => {
            const found = resolveRenamePhase(value);
            return 'problem' in found ? null : `rename phase ${found.phase.name} to ${found.name}`;
          },
          preview: (value) => {
            const found = resolveRenamePhase(value);
            return 'problem' in found ? null : previewSteps(candidatesOfPhase(found.phase), found.phase.name);
          },
          run: (value) => {
            const found = resolveRenamePhase(value);
            return 'problem' in found ? found : canvasRef.current?.applyPhaseChange(found.change);
          },
        }
      : undefined,
    deletephase: pathway
      ? {
          choices: phaseChoices,
          check: (value) => {
            if (updating) return 'a pathway update is in progress';
            const found = resolveDeletePhase(value);
            return 'problem' in found ? found.problem : null;
          },
          describe: (value) => {
            const found = resolveDeletePhase(value);
            if ('problem' in found) return null;
            return `remove phase ${found.phase.name} (${phaseStepsLabel(pathway.steps, found.phase.first_step_index, found.phase.last_step_index, leaveOut)})`;
          },
          preview: (value) => {
            const found = resolveDeletePhase(value);
            return 'problem' in found ? null : previewSteps(candidatesOfPhase(found.phase), found.phase.name);
          },
          run: (value) => {
            const found = resolveDeletePhase(value);
            return 'problem' in found ? found : canvasRef.current?.applyPhaseChange(found.change);
          },
        }
      : undefined,
    showsteps: pathway
      ? {
          check: () => (selectedFirstCandidate() ? null : 'select a box or step first'),
          describe: () => {
            const first = selectedFirstCandidate();
            return first ? `show ${stepNumbers.get(first.id)?.name ?? `candidate ${first.detector_index}`} in steps` : null;
          },
          preview: () => {
            const first = selectedFirstCandidate();
            return first ? previewSteps([first]) : null;
          },
          run: () => {
            const first = selectedFirstCandidate();
            if (!first) return;
            onGoToSteps(first.id);
            return `showing ${stepNumbers.get(first.id)?.name ?? `candidate ${first.detector_index}`} in steps`;
          },
        }
      : undefined,
    title: {
      preview: () => {
        const sel = selectedFirstCandidate();
        return sel ? previewSteps([sel]) : null;
      },
      run: (value) => canvasRef.current?.renameSelected(value) ?? { problem: 'select a box or step first' },
    },
    note: {
      preview: () => {
        const sel = selectedFirstCandidate();
        return sel ? previewSteps([sel]) : null;
      },
      run: (value) => canvasRef.current?.annotateSelected(value) ?? { problem: 'select a box or step first' },
    },
    popup: {
      preview: () => {
        const sel = selectionSummary();
        return sel ? previewSteps(sel.steps, sel.steps.length > 1 ? sel.label : undefined) : null;
      },
      run: (value) => {
        const next = value ? value === 'on' : undefined;
        return canvasRef.current?.togglePopupSelected(next) ?? { problem: 'select a box or step first' };
      },
    },
    playfrom: {
      check: (value) => {
        const target = resolvePlayTarget(value);
        return 'problem' in target ? target.problem : null;
      },
      describe: (value) => {
        const target = resolvePlayTarget(value);
        if ('problem' in target) return null;
        return `play from ${stepNumbers.get(target.id)?.name ?? `candidate ${target.detector_index}`}`;
      },
      preview: (value) => {
        const target = resolvePlayTarget(value);
        return 'problem' in target ? null : previewSteps([target]);
      },
      run: (value) => {
        const target = resolvePlayTarget(value);
        if ('problem' in target) return target;
        onPlayFromStep(target);
        return `playing from ${stepNumbers.get(target.id)?.name ?? `candidate ${target.detector_index}`}`;
      },
    },
    boxes: {
      current: () => view.detail,
      peek: (value) => (value === 'screens' || value === 'steps' ? peekField('detail', value) : null),
      run: (value) => {
        const detail = value as PathwayDetail;
        if (view.detail !== detail) track({ kind: 'boxes_switched', to: detail });
        setView((current) => ({ ...current, detail }));
        return `boxes: ${detail}`;
      },
    },
    notes: {
      current: () => (view.notes === 'hidden' ? 'off' : view.notes),
      peek: (value) => {
        const next: PathwayNotesPlacement | null = value === 'under' ? 'under' : value === 'key' ? 'key' : value === 'off' ? 'hidden' : null;
        return next ? peekField('notes', next) : null;
      },
      run: (value) => {
        setView((current) => ({
          ...current,
          notes: (value === 'key' ? 'key' : value === 'off' ? 'hidden' : 'under') as PathwayNotesPlacement,
        }));
        return `notes: ${value}`;
      },
    },
    pathwaytags: hasTags
      ? {
          current: () => (view.tags === 'hidden' ? 'off' : view.tags === 'names' || !hasShorthand ? 'only' : 'shorthand'),
          peek: (value) => {
            const next = tagsDisplay(value);
            return next ? peekField('tags', next) : null;
          },
          run: (value) => {
            const next = tagsDisplay(value);
            if (!next) return { problem: 'choose shorthand, only or off' };
            setView((current) => ({ ...current, tags: next }));
            if (next === 'shorthand' && !hasShorthand) return 'tags: shown (no dimension here has a shorthand)';
            return next === 'hidden' ? 'tags: off' : next === 'names' ? 'tags: without shorthand' : 'tags: with shorthand';
          },
        }
      : undefined,
    detours: hasDetours
      ? {
          current: () => (view.countDetours ? 'counted' : 'out'),
          peek: (value) => (value === 'counted' || value === 'out' ? peekField('countDetours', value === 'counted') : null),
          run: (value) => {
            setView((current) => ({ ...current, countDetours: value === 'counted' }));
            return `detours: ${value === 'counted' ? 'counted' : 'out'}`;
          },
        }
      : undefined,
    times: {
      current: () => (view.times ? 'on' : 'off'),
      peek: (value) => (value && value !== 'on' && value !== 'off' ? null : peekField('times', onOrToggle(value, view.times))),
      run: (value) => {
        const next = onOrToggle(value, view.times);
        setView((current) => ({ ...current, times: next }));
        return `visit times ${next ? 'on' : 'off'}`;
      },
    },
    legend: {
      current: () => (view.caption ? 'on' : 'off'),
      peek: (value) => (value && value !== 'on' && value !== 'off' ? null : peekField('caption', onOrToggle(value, view.caption))),
      run: (value) => {
        const next = onOrToggle(value, view.caption);
        setView((current) => ({ ...current, caption: next }));
        return `title and legend ${next ? 'on' : 'off'}`;
      },
    },
    phases: pathway
      ? {
          run: () => {
            const button = document.querySelector('[data-phases-toggle]')?.getBoundingClientRect();
            onOpenPhases({ list: true, at: { x: button?.left ?? 24, y: (button?.bottom ?? 80) + 6 } });
          },
        }
      : undefined,
    zoom: {
      current: () => (view.zoom === null ? 'fit' : String(Math.round(view.zoom * 100))),
      defaultValue: () => 'fit',
      peek: (value) => {
        if (!value.trim()) return null;
        const percent = argNumber(value);
        if (percent !== null && !Number.isFinite(percent)) return null;
        const control = document.querySelector('.pathway-panel .candidate-size-slider') ?? document.querySelector('.pathway-panel');
        if (!control) return null;
        const clamped = percent === null ? null : clampPathwayZoom(percent / 100);
        const was = view.zoom;
        if (was === clamped) return null;
        setSize(control, clamped);
        return () => setSize(control, was);
      },
      run: (value) => {
        const percent = argNumber(value);
        const control = document.querySelector('.pathway-panel .candidate-size-slider') ?? document.querySelector('.pathway-panel');
        if (!control) return;
        const clamped = percent === null ? null : clampPathwayZoom(percent / 100);
        setSize(control, clamped);
        return clamped === null ? 'zoom: fit' : `zoom: ${Math.round(clamped * 100)}%`;
      },
    },
    download: {
      check: (value) => {
        if (!hasFigure) return noFigure;
        if (value === 'csv') return downloading || updating ? 'a download is in progress' : null;
        return downloading || updating ? 'the figure is being made' : null;
      },
      run: async (value) => {
        if (!hasFigure) return { problem: noFigure };
        if (value === 'csv') {
          const downloaded = await onDownloadTables();
          return downloaded ? 'downloaded the pathway tables' : { problem: 'could not download the pathway tables' };
        }
        const downloaded = await onDownload(value === 'svg' ? 'svg' : 'png');
        return downloaded ? `downloaded the ${value.toUpperCase()} figure` : { problem: 'could not download the figure' };
      },
    },
  };
}
