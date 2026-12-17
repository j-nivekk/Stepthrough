// Which tags stand under a screen of the pathway, and for which of its steps (drawn by pathwayFigure.ts).

import type { CodingDimension, CodingScheme, CodingTag, PathwayStep } from '../types';
import { numberRange } from './stepNumbers';

/** Tags with the shorthand of their dimension in front (where it has one), the tags alone, or no tags. */
export type PathwayTagsDisplay = 'shorthand' | 'names' | 'hidden';

/** What a pathway needs to show tags: the dimensions to show, in order, and the ids of the tags of each step. */
export interface PathwayTagSource {
  dimensions: readonly CodingDimension[];
  ofStep: ReadonlyMap<string, readonly string[]>;
}

export interface PathwayTagChip {
  dimension: CodingDimension;
  tags: CodingTag[];
  /** Shown before the tags, in quieter text; empty without one. */
  shorthand: string;
}

/** Tags that belong to the same steps of a screen. */
export interface PathwayTagLine {
  /** Those steps, as in "4, 6–7"; empty when they are all the steps on the screen. */
  steps: string;
  chips: PathwayTagChip[];
}

/** The steps at these places among the steps of a screen, with neighbours in the journey as one range. */
function stepRanges(steps: readonly PathwayStep[], at: readonly number[], numberOf: (step: PathwayStep) => string): string {
  const ranges: PathwayStep[][] = [];
  for (const index of at) {
    const step = steps[index];
    const current = ranges[ranges.length - 1];
    const before = current?.[current.length - 1];
    // the opening screen is no step, and a detour left out of the counts has numbers of its own (13a): neither runs on
    // into the next number
    const runsOn =
      before !== undefined &&
      before.step_index !== 0 &&
      step.step_index === before.step_index + 1 &&
      /[a-z]$/.test(numberOf(step)) === /[a-z]$/.test(numberOf(before));
    if (runsOn) current.push(step);
    else ranges.push([step]);
  }
  return ranges.map((range) => numberRange(numberOf(range[0]), numberOf(range[range.length - 1]))).join(', ');
}

/**
 * The tags under a screen. Tags of all its steps come first, without a number; the others follow with the steps they
 * belong to, tags of the same steps together. Within a line they keep the order of the coding scheme, and look as on
 * the steps (StepTags.tsx): with a shorthand, the tags of a dimension share one chip; without, each has its own.
 */
export function pathwayTagLines(
  steps: readonly PathwayStep[],
  source: PathwayTagSource | undefined,
  display: PathwayTagsDisplay,
  numberOf: (step: PathwayStep) => string,
): PathwayTagLine[] {
  if (!source || display === 'hidden' || !steps.length) return [];
  const given = steps.map((step) => new Set(source.ofStep.get(step.step_id) ?? []));
  const lines = new Map<string, { at: number[]; chips: PathwayTagChip[] }>();
  for (const dimension of source.dimensions) {
    const shorthand = display === 'shorthand' ? dimension.short_name?.trim() ?? '' : '';
    for (const tag of dimension.tags) {
      const at = given.flatMap((tags, index) => (tags.has(tag.id) ? [index] : []));
      if (!at.length) continue;
      const key = at.join(' ');
      const line = lines.get(key) ?? { at, chips: [] };
      lines.set(key, line);
      const last = line.chips[line.chips.length - 1];
      if (shorthand && last?.dimension.id === dimension.id) last.tags.push(tag);
      else line.chips.push({ dimension, tags: [tag], shorthand });
    }
  }
  return [...lines.values()]
    .sort((a, b) => Number(b.at.length === steps.length) - Number(a.at.length === steps.length) || a.at[0] - b.at[0] || b.at.length - a.at.length)
    .map(({ at, chips }) => ({ steps: at.length === steps.length ? '' : stepRanges(steps, at, numberOf), chips }));
}

/** The dimensions that have a tag on at least one of these steps, in the order of the coding scheme. */
export function dimensionsInUse(scheme: CodingScheme, stepTags: Iterable<readonly string[]>): CodingDimension[] {
  const given = new Set<string>();
  for (const tags of stepTags) for (const id of tags) given.add(id);
  return scheme.dimensions.filter((dimension) => dimension.tags.some((tag) => given.has(tag.id)));
}
