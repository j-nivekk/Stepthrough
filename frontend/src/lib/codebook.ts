// Pure formatting and decision helpers for importing a CSV codebook into a project's coding scheme.

import type {
  CodebookCheck,
  CodebookDifference,
  CodebookFilled,
  CodebookMissing,
  CodebookNewDimension,
  CodebookNewTags,
  CodebookProblem,
} from '../types';
import { lowerOutsideQuotes } from './formatters';

export function pluralCount(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatProblem(problem: CodebookProblem): string {
  const text = lowerOutsideQuotes(problem.message);
  return problem.row === null ? text : `row ${problem.row}: ${text}`;
}

export function checkSummaryLine(filename: string, check: CodebookCheck): string {
  const dims = pluralCount(check.dimension_count, 'dimension', 'dimensions');
  const tags = pluralCount(check.tag_count, 'tag', 'tags');
  return `${filename}: ${dims}, ${tags}. nothing has changed yet.`;
}

export function describeNewDimension(dimension: CodebookNewDimension): string {
  const perStep = dimension.tags_per_step === 'one' ? 'one tag per step' : 'several tags per step';
  const tags = dimension.tags.length === 0 ? 'no tags' : pluralCount(dimension.tags.length, 'tag', 'tags');
  return `new dimension, ${perStep}, ${tags}`;
}

export function describeNewTags(entry: CodebookNewTags): string {
  const count = `${entry.tags.length} new ${entry.tags.length === 1 ? 'tag' : 'tags'}`;
  return `${count}: ${entry.tags.join(', ')}`;
}

export function fieldLabel(field: CodebookFilled['field'] | CodebookDifference['field']): string {
  switch (field) {
    case 'name':
      return 'name';
    case 'short_name':
      return 'short name';
    case 'description':
      return 'description';
    case 'tags_per_step':
      return 'tags per step';
  }
}

export function describeFilled(item: CodebookFilled): string {
  const label = fieldLabel(item.field);
  const subject = item.tag === null ? item.dimension : `${item.tag} in ${item.dimension}`;
  return `${label} of ${subject}: ${item.value}`;
}

export function describeDifferenceLabel(diff: CodebookDifference): string {
  if (diff.field === 'tags_per_step') {
    return `tags per step in ${diff.dimension}`;
  }
  const label = fieldLabel(diff.field);
  const subject = diff.tag === null ? diff.dimension : `${diff.tag} in ${diff.dimension}`;
  return `${label} of ${subject}`;
}

export function formatDifferenceValue(diff: CodebookDifference, which: 'current' | 'from_file'): string {
  const raw = which === 'current' ? diff.current : diff.from_file;
  if (diff.field === 'tags_per_step') {
    return raw === 'one' ? 'one tag per step' : 'several tags per step';
  }
  return raw;
}

export function blockedDifferenceText(diff: CodebookDifference): string {
  const count = diff.blocked_by_steps;
  return count === 1
    ? 'the file has one tag per step, but 1 step has several, so this stays as it is.'
    : `the file has one tag per step, but ${count} steps have several, so this stays as it is.`;
}

export function describeMissing(item: CodebookMissing): { name: string; usage: string | null } {
  const name = item.tag === null ? item.dimension : `${item.dimension}: ${item.tag}`;
  const usage = item.step_count > 0 ? `on ${pluralCount(item.step_count, 'step', 'steps')}` : null;
  return { name, usage };
}

/** What to do about a name changed in the file, which looks like a new one: said once for the whole list, as a short
 *  extra codebook leaves out most of the project. */
export function renamedHint(missing: readonly CodebookMissing[]): string | null {
  const maybe = missing.filter((item) => item.maybe_renamed);
  if (maybe.length === 0) return null;
  const which = maybe.length === 1 && missing.length === 1 ? 'this' : 'one of these';
  return maybe.some((item) => item.step_count > 0)
    ? `renamed ${which} in the file? rename it here instead, so the steps that have it keep it.`
    : `renamed ${which} in the file? rename it here instead.`;
}

export function choosableDifferences(check: CodebookCheck): CodebookDifference[] {
  return check.differences.filter((diff) => diff.blocked_by_steps === 0);
}

/** Whether importing `check` with the selected `useFileKeys` would change anything in the project. */
export function wouldImportChange(check: CodebookCheck, useFileKeys: ReadonlySet<string>): boolean {
  if (check.problems.length > 0) return false;
  if (check.new_dimensions.length > 0 || check.new_tags.length > 0 || check.filled.length > 0) return true;
  return choosableDifferences(check).some((diff) => useFileKeys.has(diff.key));
}

/** Keep only those earlier choices whose keys still appear as choosable differences after a re-check. */
export function reconcileChoices(check: CodebookCheck, previous: ReadonlySet<string>): Set<string> {
  const allowed = new Set(choosableDifferences(check).map((diff) => diff.key));
  const kept = new Set<string>();
  for (const key of previous) {
    if (allowed.has(key)) kept.add(key);
  }
  return kept;
}

/** Message shown when the project already has everything in the file and there are no differences to choose between. */
export function noChangesMessage(check: CodebookCheck): string | null {
  if (
    check.problems.length === 0 &&
    check.new_dimensions.length === 0 &&
    check.new_tags.length === 0 &&
    check.filled.length === 0 &&
    check.differences.length === 0
  ) {
    return 'this project already has everything in the file.';
  }
  return null;
}

/** Short status sentence describing what an import did, for the `role="status"` banner after returning to the scheme. */
export function formatImportedStatus(
  filename: string,
  check: CodebookCheck,
  useFileKeys: ReadonlySet<string>,
): string {
  const addedDims = check.new_dimensions.length;
  const addedTags =
    check.new_dimensions.reduce((total, dim) => total + dim.tags.length, 0) +
    check.new_tags.reduce((total, entry) => total + entry.tags.length, 0);
  const chosenDiffs = choosableDifferences(check).filter((diff) => useFileKeys.has(diff.key));
  const changedTexts = check.filled.length + chosenDiffs.filter((diff) => diff.field !== 'tags_per_step').length;
  const changedSettings = chosenDiffs.filter((diff) => diff.field === 'tags_per_step').length;

  const parts: string[] = [];
  if (addedDims > 0 && addedTags > 0) {
    parts.push(`${pluralCount(addedDims, 'dimension', 'dimensions')} and ${pluralCount(addedTags, 'tag', 'tags')} added`);
  } else if (addedDims > 0) {
    parts.push(`${pluralCount(addedDims, 'dimension', 'dimensions')} added`);
  } else if (addedTags > 0) {
    parts.push(`${pluralCount(addedTags, 'tag', 'tags')} added`);
  }

  if (changedTexts > 0) {
    parts.push(`${pluralCount(changedTexts, 'text', 'texts')} changed`);
  }
  if (changedSettings > 0) {
    parts.push(`${pluralCount(changedSettings, 'setting', 'settings')} changed`);
  }

  return parts.length > 0 ? `imported ${filename}: ${parts.join(', ')}` : `imported ${filename}`;
}

/** Whether an error comes from the browser refusing to read a file that changed on disk after it was chosen. */
export function isFileReadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return (error as { name?: unknown }).name === 'NotReadableError';
}
