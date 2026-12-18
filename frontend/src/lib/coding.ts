// Pure logic for the project coding scheme: grouping a step's tags in scheme order, checking tag presence
// across several steps, applying tag deltas optimistically (including single-tag dimension replacement),
// and resolving typed tag names for the popover and command bar.

import type { CandidateFrame, CodingDimension, CodingScheme, CodingTag, RunDetail } from '../types';
import type { CommandChoice } from './commands';

export const DIMENSION_NAME_MAX = 60;
export const SHORT_NAME_MAX = 24;
export const TAG_NAME_MAX = 80;
export const DESCRIPTION_MAX = 500;
export const EMPTY_CODING_SCHEME: CodingScheme = { dimensions: [] };

/** The cache key of one of a project's coding schemes; with no `schemeId` the project's first (or none). */
export const codingSchemeKey = (projectId: string | null, schemeId?: string | null) =>
  ['coding-scheme', projectId, schemeId ?? 'first'] as const;

/** The cache key of a project's list of coding schemes. */
export const codingSchemesKey = (projectId: string | null) => ['coding-schemes', projectId] as const;

/** The cache key of a run's scheme and the tags it keeps in others. */
export const runCodingSchemeKey = (runId: string | null) => ['run-coding-scheme', runId] as const;

/** How many tags each dimension of a scheme has, in order: what its stripe is drawn from. */
export const tagCountsOf = (scheme: CodingScheme): number[] => scheme.dimensions.map((dimension) => dimension.tags.length);
export const dimensionNamesOf = (scheme: CodingScheme): string[] => scheme.dimensions.map((dimension) => dimension.name);

export interface GroupedStepTags {
  dimension: CodingDimension;
  tags: CodingTag[];
}

export interface StepTagEntry {
  dimension: CodingDimension;
  tag: CodingTag;
}

export type TagPresence = 'all' | 'some' | 'none';

export interface TagDelta {
  add: string[];
  remove: string[];
}

export type FindTagResult =
  | { kind: 'found'; dimension: CodingDimension; tag: CodingTag }
  | { kind: 'ambiguous'; tagName: string; dimensions: CodingDimension[]; problem: string }
  | { kind: 'unknown'; dimension?: CodingDimension; dimensionQuery?: string; tagQuery: string; problem: string };

/** Format a list of names as plain English ("a and b", "a, b and c"). */
function formatNameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** A step's tags grouped by dimension, in the order of the coding scheme. Unknown ids (e.g. deleted tags) are skipped. */
export function groupStepTags(
  scheme: CodingScheme | undefined,
  tagIds: readonly string[] | undefined,
): GroupedStepTags[] {
  if (!scheme?.dimensions.length || !tagIds?.length) return [];
  const present = new Set(tagIds);
  const grouped: GroupedStepTags[] = [];
  for (const dimension of scheme.dimensions) {
    const tags = dimension.tags.filter((tag) => present.has(tag.id));
    if (tags.length) grouped.push({ dimension, tags });
  }
  return grouped;
}

/** A step's tags as a flat list with their dimension, in scheme order. Unknown ids are skipped. */
export function stepTagsInOrder(
  scheme: CodingScheme | undefined,
  tagIds: readonly string[] | undefined,
): StepTagEntry[] {
  return groupStepTags(scheme, tagIds).flatMap(({ dimension, tags }) =>
    tags.map((tag) => ({ dimension, tag })),
  );
}

/** Tooltip for a dimension's short name on a step: gives its full name and description when there is one. */
export function dimensionTooltip(dimension: CodingDimension): string {
  return dimension.description ? `${dimension.name}\n${dimension.description}` : dimension.name;
}

/** Tooltip for a tag on a step: gives the full dimension name, the tag, and the tag's description when there is one. */
export function tagTooltip(dimension: CodingDimension, tag: CodingTag): string {
  const head = `${dimension.name}: ${tag.name}`;
  return tag.description ? `${head}\n${tag.description}` : head;
}

/** Whether a dimension's short name can stand unambiguously for it in commands (neither shared with another
 *  dimension's short name nor equal to another dimension's full name, ignoring case). */
function hasUniqueShortName(scheme: CodingScheme | undefined, dimension: CodingDimension): boolean {
  const short = dimension.short_name?.trim();
  if (!short) return false;
  const lower = short.toLowerCase();
  if (!scheme) return true;
  return !scheme.dimensions.some(
    (other) =>
      other.id !== dimension.id &&
      (other.short_name?.trim().toLowerCase() === lower || other.name.toLowerCase() === lower),
  );
}

/** How to name a dimension in short command messages: its short name when unambiguous, else its full name. */
function dimensionRef(scheme: CodingScheme | undefined, dimension: CodingDimension): string {
  const short = dimension.short_name?.trim();
  return short && hasUniqueShortName(scheme, dimension) ? short : dimension.name;
}

/** Name a tag in plain text (for command suggestions and messages): `‹short name›: ‹tag›` when the dimension has an
 *  unambiguous short name; `‹full name›: ‹tag›` when its short name clashes with another dimension or another
 *  dimension has a tag of the same name; otherwise the tag alone. */
export function tagLabel(
  scheme: CodingScheme | undefined,
  dimension: CodingDimension,
  tag: CodingTag,
): string {
  const short = dimension.short_name?.trim();
  if (short) {
    return `${dimensionRef(scheme, dimension)}: ${tag.name}`;
  }
  const lowerTag = tag.name.toLowerCase();
  const shared =
    scheme?.dimensions.some(
      (other) =>
        other.id !== dimension.id && other.tags.some((entry) => entry.name.toLowerCase() === lowerTag),
    ) ?? false;
  return shared ? `${dimension.name}: ${tag.name}` : tag.name;
}

/** Whether a tag is on all, some, or none of the given steps. */
export function tagPresence(
  steps: ReadonlyArray<Pick<CandidateFrame, 'tags'>>,
  tagId: string,
): TagPresence {
  if (!steps.length) return 'none';
  let count = 0;
  for (const step of steps) {
    if (step.tags?.includes(tagId)) count += 1;
  }
  if (count === 0) return 'none';
  if (count === steps.length) return 'all';
  return 'some';
}

/** What clicking a tag asks for: if every step has it, remove it from all; otherwise add it to all. */
export function tagToggleChange(
  steps: ReadonlyArray<Pick<CandidateFrame, 'tags'>>,
  tagId: string,
): TagDelta {
  return tagPresence(steps, tagId) === 'all'
    ? { add: [], remove: [tagId] }
    : { add: [tagId], remove: [] };
}

/** Apply an add/remove tag delta to one step's tag ids, replacing any earlier tag in a one-tag dimension. */
export function applyTagDeltaToCandidate(
  tagIds: readonly string[] | undefined,
  delta: TagDelta,
  scheme: CodingScheme | undefined,
): string[] {
  const removeSet = new Set(delta.remove);
  let next = (tagIds ?? []).filter((id) => !removeSet.has(id));
  if (!delta.add.length) return next;

  const dimensionByTagId = new Map<string, CodingDimension>();
  for (const dimension of scheme?.dimensions ?? []) {
    for (const tag of dimension.tags) {
      dimensionByTagId.set(tag.id, dimension);
    }
  }

  for (const addedId of delta.add) {
    const dimension = dimensionByTagId.get(addedId);
    if (dimension && !dimension.multiple) {
      const siblingIds = new Set(dimension.tags.map((tag) => tag.id));
      next = next.filter((id) => id === addedId || !siblingIds.has(id));
    }
    if (!next.includes(addedId)) next.push(addedId);
  }
  return next;
}

function sameTagList(a: readonly string[] | undefined, b: readonly string[]): boolean {
  const left = a ?? [];
  if (left.length !== b.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== b[index]) return false;
  }
  return true;
}

/** A run with a tag change applied to some of its steps, for showing it at once before the server answers. */
export function withCandidateTags(
  detail: RunDetail | undefined,
  candidateIds: readonly string[],
  delta: TagDelta,
  scheme: CodingScheme | undefined,
): RunDetail | undefined {
  if (!detail || !candidateIds.length || (!delta.add.length && !delta.remove.length)) return detail;
  const chosen = new Set(candidateIds);
  let changed = false;
  const candidates = detail.candidates.map((candidate) => {
    if (!chosen.has(candidate.id)) return candidate;
    const nextTags = applyTagDeltaToCandidate(candidate.tags, delta, scheme);
    if (sameTagList(candidate.tags, nextTags)) return candidate;
    changed = true;
    return { ...candidate, tags: nextTags };
  });
  return changed ? { ...detail, candidates } : detail;
}

/** Put a run's step tags right from the server's answer, skipping steps with a newer change still in flight. */
export function patchCandidateTags(
  detail: RunDetail | undefined,
  tagsByCandidateId: Record<string, string[]>,
  skipCandidateIds?: ReadonlySet<string>,
): RunDetail | undefined {
  if (!detail) return detail;
  let changed = false;
  const candidates = detail.candidates.map((candidate) => {
    if (skipCandidateIds?.has(candidate.id)) return candidate;
    const updated = tagsByCandidateId[candidate.id];
    if (!updated || sameTagList(candidate.tags, updated)) return candidate;
    changed = true;
    return { ...candidate, tags: updated };
  });
  return changed ? { ...detail, candidates } : detail;
}

export type DimensionPrefixMatch =
  | { kind: 'found'; dimension: CodingDimension; rest: string }
  | { kind: 'ambiguous'; prefix: string; dimensions: CodingDimension[]; rest: string };

/** Split `dimension: tag` when the text before a colon names a dimension in `scheme` by full name or short name
 *  (ignoring case). Full names win over another dimension's equal short name; a short name shared by several
 *  dimensions is reported as ambiguous. Checks colons right-to-left so names containing colons match in full. */
export function splitDimensionPrefix(
  scheme: CodingScheme,
  text: string,
): DimensionPrefixMatch | null {
  const colons: number[] = [];
  for (let index = text.indexOf(':'); index >= 0; index = text.indexOf(':', index + 1)) {
    colons.push(index);
  }
  if (!colons.length) return null;

  // Full names first so a full name always wins over another dimension's equal short name.
  for (let i = colons.length - 1; i >= 0; i -= 1) {
    const index = colons[i];
    const left = text.slice(0, index).trim().replace(/\s+/g, ' ').toLowerCase();
    if (!left) continue;
    const dimension = scheme.dimensions.find((entry) => entry.name.toLowerCase() === left);
    if (dimension) return { kind: 'found', dimension, rest: text.slice(index + 1).trim() };
  }

  for (let i = colons.length - 1; i >= 0; i -= 1) {
    const index = colons[i];
    const rawPrefix = text.slice(0, index).trim();
    const left = rawPrefix.replace(/\s+/g, ' ').toLowerCase();
    if (!left) continue;
    const matches = scheme.dimensions.filter((entry) => entry.short_name?.trim().toLowerCase() === left);
    if (matches.length === 1) {
      return { kind: 'found', dimension: matches[0], rest: text.slice(index + 1).trim() };
    }
    if (matches.length > 1) {
      return { kind: 'ambiguous', prefix: rawPrefix, dimensions: matches, rest: text.slice(index + 1).trim() };
    }
  }

  return null;
}

/** Find a tag in `scheme` from typed text (`reel`, `finished: yes`, or `type of post: reel`), ignoring case. */
export function findTag(scheme: CodingScheme | undefined, input: string): FindTagResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { kind: 'unknown', tagQuery: '', problem: 'give a tag name' };
  }
  if (!scheme?.dimensions.length) {
    return {
      kind: 'unknown',
      tagQuery: trimmed,
      problem: 'no coding scheme yet: use /new dimension or /open coding scheme',
    };
  }

  const prefixed = splitDimensionPrefix(scheme, trimmed);
  if (prefixed?.kind === 'ambiguous') {
    const names = prefixed.dimensions.map((dimension) => dimension.name);
    return {
      kind: 'ambiguous',
      tagName: prefixed.rest,
      dimensions: prefixed.dimensions,
      problem: `"${prefixed.prefix}" matches ${formatNameList(names)}: use the full dimension name`,
    };
  }
  if (prefixed?.kind === 'found') {
    const { dimension, rest } = prefixed;
    const ref = dimensionRef(scheme, dimension);
    if (!rest) {
      return {
        kind: 'unknown',
        dimension,
        tagQuery: '',
        problem: `give a tag name after "${ref}:"`,
      };
    }
    const lowerRest = rest.toLowerCase();
    const tag = dimension.tags.find((entry) => entry.name.toLowerCase() === lowerRest);
    if (tag) return { kind: 'found', dimension, tag };
    return {
      kind: 'unknown',
      dimension,
      tagQuery: rest,
      problem: `there is no tag "${rest}" in ${ref}. make it with /new tag ${ref}: ${rest}`,
    };
  }

  const lower = trimmed.toLowerCase();
  const matches: StepTagEntry[] = [];
  for (const dimension of scheme.dimensions) {
    for (const tag of dimension.tags) {
      if (tag.name.toLowerCase() === lower) matches.push({ dimension, tag });
    }
  }
  if (matches.length === 1) {
    return { kind: 'found', dimension: matches[0].dimension, tag: matches[0].tag };
  }
  if (matches.length > 1) {
    const dimensions = matches.map((entry) => entry.dimension);
    const names = dimensions.map((dimension) => dimensionRef(scheme, dimension));
    const example = tagLabel(scheme, dimensions[0], matches[0].tag);
    return {
      kind: 'ambiguous',
      tagName: matches[0].tag.name,
      dimensions,
      problem: `"${matches[0].tag.name}" is in ${formatNameList(names)}: prefix it with the dimension, as ${example}`,
    };
  }

  // If the text had a colon that didn't match a tag literally, report the unknown dimension.
  const colon = trimmed.indexOf(':');
  if (colon > 0) {
    const dimQuery = trimmed.slice(0, colon).trim();
    const tagQuery = trimmed.slice(colon + 1).trim();
    if (dimQuery) {
      return {
        kind: 'unknown',
        dimensionQuery: dimQuery,
        tagQuery,
        problem: `there is no dimension called "${dimQuery}". make it with /new dimension ${dimQuery}`,
      };
    }
  }

  const howToMake =
    scheme.dimensions.length === 1
      ? `/new tag ${dimensionRef(scheme, scheme.dimensions[0])}: ${trimmed}`
      : `/new tag ‹dimension›: ${trimmed}`;
  return {
    kind: 'unknown',
    tagQuery: trimmed,
    problem: `there is no tag "${trimmed}". make it with ${howToMake}`,
  };
}

/** Completion choices for `/tag` and `/untag`: suggests `tagLabel` (using full names when two dimensions share a
 *  short name) while still accepting bare unique tag names and `‹full name›: ‹tag›` when typed. */
export function tagCommandChoices(scheme: CodingScheme | undefined): CommandChoice[] {
  if (!scheme?.dimensions.length) return [];
  const counts = new Map<string, number>();
  for (const dimension of scheme.dimensions) {
    for (const tag of dimension.tags) {
      const key = tag.name.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const choices: CommandChoice[] = [];
  for (const dimension of scheme.dimensions) {
    for (const tag of dimension.tags) {
      const primary = tagLabel(scheme, dimension, tag);
      const qualified = `${dimension.name}: ${tag.name}`;
      choices.push({ value: primary, note: dimension.name });
      if (qualified.toLowerCase() !== primary.toLowerCase()) {
        choices.push({ value: qualified, note: dimension.name, suggest: false });
      }
      if ((counts.get(tag.name.toLowerCase()) ?? 0) === 1 && tag.name.toLowerCase() !== primary.toLowerCase()) {
        choices.push({ value: tag.name, note: dimension.name, suggest: false });
      }
    }
  }
  return choices;
}

/** Completion choices for `/new tag ‹dimension›: ‹name›`: suggests the unambiguous short name (falling back to the
 *  full name on clash) while still accepting the full name when typed. */
export function newTagCommandChoices(scheme: CodingScheme | undefined): CommandChoice[] {
  if (!scheme?.dimensions.length) return [];
  const choices: CommandChoice[] = [];
  for (const dimension of scheme.dimensions) {
    const ref = dimensionRef(scheme, dimension);
    const count = `${dimension.tags.length} ${dimension.tags.length === 1 ? 'tag' : 'tags'}`;
    const primary = `${ref}: `;
    const full = `${dimension.name}: `;
    const note = ref !== dimension.name ? `${dimension.name}, ${count}` : count;
    choices.push({ value: primary, note, runs: false });
    if (full.toLowerCase() !== primary.toLowerCase()) {
      choices.push({ value: full, note: count, runs: false, suggest: false });
    }
  }
  return choices;
}

/** Validate a new dimension name for `/new dimension ‹name›` or the scheme dialog. */
export function validateDimensionName(
  scheme: CodingScheme | undefined,
  rawName: string,
  ignoreDimensionId?: string,
): { name: string } | { problem: string } {
  const name = rawName.trim();
  if (!name) return { problem: 'give a dimension name' };
  if (name.length > DIMENSION_NAME_MAX) {
    return { problem: `dimension names are at most ${DIMENSION_NAME_MAX} characters` };
  }
  const lower = name.toLowerCase();
  const duplicate = scheme?.dimensions.some(
    (dimension) => dimension.id !== ignoreDimensionId && dimension.name.toLowerCase() === lower,
  );
  if (duplicate) return { problem: `a dimension called "${name}" already exists` };
  return { name };
}

/** Validate a tag name within one dimension. */
export function validateTagName(
  dimension: CodingDimension,
  rawName: string,
  ignoreTagId?: string,
  scheme?: CodingScheme,
): { name: string } | { problem: string } {
  const name = rawName.trim();
  if (!name) return { problem: 'give a tag name' };
  if (name.includes(';')) return { problem: 'tag names cannot contain ";"' };
  if (name.length > TAG_NAME_MAX) {
    return { problem: `tag names are at most ${TAG_NAME_MAX} characters` };
  }
  const lower = name.toLowerCase();
  const duplicate = dimension.tags.some(
    (tag) => tag.id !== ignoreTagId && tag.name.toLowerCase() === lower,
  );
  if (duplicate) {
    const label = scheme ? dimensionRef(scheme, dimension) : dimension.name;
    return { problem: `"${name}" is already in ${label}` };
  }
  return { name };
}

/** Parse and validate `/new tag ‹dimension›: ‹name›`. */
export function parseNewTagArg(
  scheme: CodingScheme | undefined,
  rawArg: string,
): { dimension: CodingDimension; name: string } | { problem: string } {
  if (!scheme?.dimensions.length) {
    return { problem: 'no dimensions yet: make one with /new dimension ‹name›' };
  }
  const trimmed = rawArg.trim();
  if (!trimmed) return { problem: 'type ‹dimension›: ‹name›' };

  const prefixed = splitDimensionPrefix(scheme, trimmed);
  if (prefixed?.kind === 'ambiguous') {
    const names = prefixed.dimensions.map((dimension) => dimension.name);
    return {
      problem: `"${prefixed.prefix}" matches ${formatNameList(names)}: use the full dimension name`,
    };
  }
  if (prefixed?.kind === 'found') {
    const { dimension, rest } = prefixed;
    if (!rest) return { problem: `give a tag name after "${dimensionRef(scheme, dimension)}:"` };
    const checked = validateTagName(dimension, rest, undefined, scheme);
    return 'problem' in checked ? checked : { dimension, name: checked.name };
  }

  const colon = trimmed.indexOf(':');
  if (colon < 0) return { problem: 'type ‹dimension›: ‹name›' };
  const dimQuery = trimmed.slice(0, colon).trim();
  if (!dimQuery) return { problem: 'type ‹dimension›: ‹name›' };
  return {
    problem: `there is no dimension called "${dimQuery}". make it with /new dimension ${dimQuery}`,
  };
}

export interface FilteredCodingView {
  groups: GroupedStepTags[];
  addTargets: Array<{ dimension: CodingDimension; tagName: string }>;
  addProblem: string | null;
}

/** Filter dimensions and tags for the TagChoice popover, and compute which dimensions can add the typed text as a new tag. */
export function filterCodingScheme(scheme: CodingScheme, rawQuery: string): FilteredCodingView {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return {
      groups: scheme.dimensions.map((dimension) => ({ dimension, tags: dimension.tags })),
      addTargets: [],
      addProblem: null,
    };
  }

  const prefixed = splitDimensionPrefix(scheme, trimmed);
  const matchedDimIds =
    prefixed?.kind === 'found'
      ? new Set([prefixed.dimension.id])
      : prefixed?.kind === 'ambiguous'
        ? new Set(prefixed.dimensions.map((dimension) => dimension.id))
        : null;
  const lower = trimmed.toLowerCase();
  const groups: GroupedStepTags[] = [];

  for (const dimension of scheme.dimensions) {
    if (matchedDimIds && !matchedDimIds.has(dimension.id)) continue;
    const term = prefixed ? prefixed.rest.toLowerCase() : lower;
    const tags = !term
      ? dimension.tags
      : dimension.tags.filter(
          (tag) =>
            tag.name.toLowerCase().includes(term) ||
            `${dimension.name}: ${tag.name}`.toLowerCase().includes(lower) ||
            (dimension.short_name ? `${dimension.short_name}: ${tag.name}`.toLowerCase().includes(lower) : false),
        );
    if (tags.length) groups.push({ dimension, tags });
  }

  const candidateName = prefixed ? prefixed.rest : trimmed;
  if (!candidateName) return { groups, addTargets: [], addProblem: null };
  if (candidateName.includes(';')) {
    return { groups, addTargets: [], addProblem: 'tag names cannot contain ";"' };
  }
  if (candidateName.length > TAG_NAME_MAX) {
    return { groups, addTargets: [], addProblem: `tag names are at most ${TAG_NAME_MAX} characters` };
  }

  const lowerCandidate = candidateName.toLowerCase();
  const candidateDimensions =
    prefixed?.kind === 'found'
      ? [prefixed.dimension]
      : prefixed?.kind === 'ambiguous'
        ? prefixed.dimensions
        : scheme.dimensions;
  const addTargets = candidateDimensions
    .filter((dimension) => !dimension.tags.some((tag) => tag.name.toLowerCase() === lowerCandidate))
    .map((dimension) => ({ dimension, tagName: candidateName }));

  return { groups, addTargets, addProblem: null };
}

/** Vertical bounds of a row or section in viewport pixels, used to decide where a dragged item lands. */
export interface RowBox {
  top: number;
  bottom: number;
}

/**
 * Final index where a dragged item lands given each row's vertical box and the pointer's Y coordinate.
 * Decides by the middle of each row, clamps past both ends, and accounts for removing the dragged item
 * so gaps immediately adjacent to it map back to `fromIndex`.
 */
export function dragTargetIndex(boxes: readonly RowBox[], fromIndex: number, pointerY: number): number {
  const count = boxes.length;
  if (count <= 1 || fromIndex < 0 || fromIndex >= count) return fromIndex;
  let slot = 0;
  for (let index = 0; index < count; index += 1) {
    const middle = (boxes[index].top + boxes[index].bottom) / 2;
    if (pointerY > middle) slot = index + 1;
    else break;
  }
  return slot > fromIndex ? slot - 1 : slot;
}

/** Whether dropping at `toIndex` actually changes the order. */
export function dragChangesOrder(fromIndex: number, toIndex: number): boolean {
  return fromIndex >= 0 && toIndex >= 0 && fromIndex !== toIndex;
}

/** A coding scheme with one dimension moved to `toIndex`, keeping the same dimension objects and returning
 *  the same scheme object when nothing changes. */
export function moveDimensionInScheme(
  scheme: CodingScheme,
  dimensionId: string,
  toIndex: number,
): CodingScheme {
  const fromIndex = scheme.dimensions.findIndex((dimension) => dimension.id === dimensionId);
  if (fromIndex < 0) return scheme;
  const target = Math.max(0, Math.min(scheme.dimensions.length - 1, toIndex));
  if (target === fromIndex) return scheme;
  const dimensions = [...scheme.dimensions];
  const [moved] = dimensions.splice(fromIndex, 1);
  dimensions.splice(target, 0, moved);
  return { ...scheme, dimensions };
}

/** A coding scheme with one tag moved to `toIndex` within its dimension, keeping the same objects for
 *  every untouched dimension and tag, and returning the same scheme object when nothing changes. */
export function moveTagInScheme(
  scheme: CodingScheme,
  dimensionId: string,
  tagId: string,
  toIndex: number,
): CodingScheme {
  const dimIndex = scheme.dimensions.findIndex((dimension) => dimension.id === dimensionId);
  if (dimIndex < 0) return scheme;
  const dimension = scheme.dimensions[dimIndex];
  const fromIndex = dimension.tags.findIndex((tag) => tag.id === tagId);
  if (fromIndex < 0) return scheme;
  const target = Math.max(0, Math.min(dimension.tags.length - 1, toIndex));
  if (target === fromIndex) return scheme;
  const tags = [...dimension.tags];
  const [moved] = tags.splice(fromIndex, 1);
  tags.splice(target, 0, moved);
  const dimensions = scheme.dimensions.map((entry, index) =>
    index === dimIndex ? { ...entry, tags } : entry,
  );
  return { ...scheme, dimensions };
}

/** Whether a server refusal (404, 409, or 422) means our cached coding scheme may be out of date and should
 *  reload at once. Checks the numeric `status` on an Error (as `ApiError` carries) so lib/ stays free of api.ts. */
export function isSchemeRefusal(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const status = (error as { status?: unknown }).status;
  return status === 409 || status === 404 || status === 422;
}

/** Clear a text field after a save only if it still holds exactly what was sent, so typing started while the
 *  request was in flight is never wiped. */
export function clearIfUnchanged(current: string, sent: string): string {
  return current === sent ? '' : current;
}

/** Reconcile an editable draft field after saving `saved` (from raw input `sent`): if the user typed more
 *  while saving, keep their text as an active draft based on `saved`; otherwise return to the untouched value. */
export function reconcileSavedDraft(
  current: string,
  sent: string,
  saved: string,
): { draft: string; base: string; typing: boolean } {
  if (current === sent) {
    return { draft: saved, base: saved, typing: false };
  }
  return { draft: current, base: saved, typing: true };
}
