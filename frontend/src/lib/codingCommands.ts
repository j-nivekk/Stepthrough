// Command handlers for /tag and /untag, extracted from AnalysisScreen so that component stays small
// and the command behaviour can be tested directly.

import type { TagStepsOptions } from '../components/CodingProvider';
import type { CandidateFrame, CodingScheme } from '../types';
import { findTag, tagCommandChoices, type TagDelta } from './coding';
import type { CommandHandler, CommandPreview } from './commands';
import { lowerOutsideQuotes } from './formatters';
import { pluralSteps } from './stepTargets';

export interface TagCommandContext {
  scheme: CodingScheme;
  selected: CandidateFrame[];
  active: CandidateFrame | null;
  stepName: (step: CandidateFrame) => string;
  preview: (steps: CandidateFrame[], heading?: string) => CommandPreview | null;
  tagSteps: (candidateIds: string[], delta: TagDelta, options?: TagStepsOptions) => Promise<void>;
}

function targetSteps(ctx: TagCommandContext): CandidateFrame[] {
  if (ctx.selected.length > 0) return ctx.selected;
  return ctx.active ? [ctx.active] : [];
}

function targetLabel(ctx: TagCommandContext, steps: CandidateFrame[]): string {
  if (steps.length === 1) return ctx.stepName(steps[0]);
  return `the ${pluralSteps(steps.length, 'selected')}`;
}

/** Build the command handler for `/tag ‹tag›` (add) or `/untag ‹tag›` (remove). */
export function buildTagCommandHandler(mode: 'add' | 'remove', ctx: TagCommandContext): CommandHandler {
  return {
    choices: () => tagCommandChoices(ctx.scheme),
    check: (arg: string) => {
      if (!targetSteps(ctx).length) return 'no step is active';
      const found = findTag(ctx.scheme, arg);
      return found.kind === 'found' ? null : found.problem;
    },
    describe: (arg: string) => {
      const steps = targetSteps(ctx);
      if (!steps.length) return null;
      const found = findTag(ctx.scheme, arg);
      if (found.kind !== 'found') return null;
      const label = targetLabel(ctx, steps);
      return mode === 'add' ? `tag ${label} with ${found.tag.name}` : `remove ${found.tag.name} from ${label}`;
    },
    preview: () => {
      if (ctx.selected.length > 1) return ctx.preview(ctx.selected, `${ctx.selected.length} selected steps`);
      if (ctx.selected.length === 1) return ctx.preview(ctx.selected);
      return ctx.active ? ctx.preview([ctx.active]) : null;
    },
    run: async (arg: string) => {
      const steps = targetSteps(ctx);
      if (!steps.length) return { problem: 'no step is active' };
      const found = findTag(ctx.scheme, arg);
      if (found.kind !== 'found') return { problem: found.problem };
      const ids = steps.map((step) => step.id);
      const delta: TagDelta = mode === 'add' ? { add: [found.tag.id], remove: [] } : { add: [], remove: [found.tag.id] };
      try {
        await ctx.tagSteps(ids, delta, { reportError: 'handled' });
      } catch (error) {
        return { problem: error instanceof Error ? lowerOutsideQuotes(error.message) : 'could not update tags' };
      }
      const label = targetLabel(ctx, steps);
      return mode === 'add' ? `tagged ${label} with ${found.tag.name}` : `removed ${found.tag.name} from ${label}`;
    },
  };
}
