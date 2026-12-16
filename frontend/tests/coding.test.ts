import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DESCRIPTION_MAX,
  applyTagDeltaToCandidate,
  clearIfUnchanged,
  dragChangesOrder,
  dragTargetIndex,
  filterCodingScheme,
  findTag,
  groupStepTags,
  isSchemeRefusal,
  moveDimensionInScheme,
  moveTagInScheme,
  parseNewTagArg,
  patchCandidateTags,
  reconcileSavedDraft,
  stepTagsInOrder,
  tagCommandChoices,
  tagPresence,
  tagToggleChange,
  tagTooltip,
  validateDimensionName,
  validateTagName,
  withCandidateTags,
  type RowBox,
} from '../src/lib/coding';
import { isEditableElement } from '../src/lib/utils';
import type { CandidateFrame, CodingDimension, CodingScheme, RunDetail } from '../src/types';

const dim = (
  id: string,
  name: string,
  multiple: boolean,
  tags: Array<{ id: string; name: string; description?: string | null; step_count?: number }>,
): CodingDimension => ({
  id,
  name,
  description: null,
  multiple,
  column: `tags_${name.toLowerCase().replace(/\s+/g, '_')}`,
  tags: tags.map((tag) => ({
    id: tag.id,
    name: tag.name,
    description: tag.description ?? null,
    step_count: tag.step_count ?? 0,
  })),
});

const scheme: CodingScheme = {
  dimensions: [
    dim('d1', 'type of post', false, [
      { id: 't1', name: 'reel' },
      { id: 't2', name: 'story' },
      { id: 't3', name: 'other' },
    ]),
    dim('d2', 'gesture', true, [
      { id: 't4', name: 'tap' },
      { id: 't5', name: 'scroll', description: 'vertical swipe on feed' },
      { id: 't6', name: 'other' },
    ]),
  ],
};

const step = (id: string, tags?: string[]) => ({ id, tags }) as CandidateFrame;

test('groupStepTags orders dimensions and tags by the scheme and skips unknown ids', () => {
  const grouped = groupStepTags(scheme, ['t6', 'deleted-tag', 't4', 't2']);
  assert.deepEqual(
    grouped.map(({ dimension, tags }) => [dimension.id, tags.map((tag) => tag.id)]),
    [
      ['d1', ['t2']],
      ['d2', ['t4', 't6']],
    ],
  );

  // Flat list preserves exact scheme order and skips unknown ids
  assert.deepEqual(
    stepTagsInOrder(scheme, ['deleted', 't5', 't1']).map(({ dimension, tag }) => `${dimension.name}:${tag.name}`),
    ['type of post:reel', 'gesture:scroll'],
  );

  assert.deepEqual(groupStepTags(scheme, ['gone-1', 'gone-2']), []);
  assert.deepEqual(groupStepTags(undefined, ['t1']), []);
  assert.deepEqual(groupStepTags(scheme, undefined), []);
});

test('tagTooltip always includes the dimension name', () => {
  const postDim = scheme.dimensions[0];
  const gestureDim = scheme.dimensions[1];
  assert.equal(tagTooltip(postDim, postDim.tags[0]), 'type of post');
  assert.equal(tagTooltip(gestureDim, gestureDim.tags[1]), 'gesture: vertical swipe on feed');
});

test('tagPresence and tagToggleChange handle all, some, none and empty step lists', () => {
  const steps = [step('a', ['t1', 't4']), step('b', ['t1']), step('c', ['t1', 't5'])];

  assert.equal(tagPresence(steps, 't1'), 'all');
  assert.equal(tagPresence(steps, 't4'), 'some');
  assert.equal(tagPresence(steps, 't2'), 'none');
  assert.equal(tagPresence([], 't1'), 'none');

  // On all: remove from all; on some (mixed) or none: add to all
  assert.deepEqual(tagToggleChange(steps, 't1'), { add: [], remove: ['t1'] });
  assert.deepEqual(tagToggleChange(steps, 't4'), { add: ['t4'], remove: [] });
  assert.deepEqual(tagToggleChange(steps, 't2'), { add: ['t2'], remove: [] });
});

test('applyTagDeltaToCandidate and withCandidateTags replace tags in one-tag dimensions and keep multi-tag ones', () => {
  // Single-tag dimension replaces previous tag while keeping tags from other dimensions
  assert.deepEqual(applyTagDeltaToCandidate(['t1', 't4'], { add: ['t2'], remove: [] }, scheme), ['t4', 't2']);
  // Multi-tag dimension keeps earlier tags in the same dimension
  assert.deepEqual(applyTagDeltaToCandidate(['t1', 't4'], { add: ['t5'], remove: [] }, scheme), ['t1', 't4', 't5']);
  // Removal drops only listed tags
  assert.deepEqual(applyTagDeltaToCandidate(['t1', 't4', 't5'], { add: [], remove: ['t4'] }, scheme), ['t1', 't5']);

  const detail = {
    candidates: [step('c1', ['t1', 't4']), step('c2', ['t2']), step('c3', undefined)],
  } as unknown as RunDetail;

  const updated = withCandidateTags(detail, ['c1', 'c3'], { add: ['t2'], remove: [] }, scheme);
  assert.deepEqual(
    updated?.candidates.map((candidate) => candidate.tags),
    [['t4', 't2'], ['t2'], ['t2']],
  );
  // Untouched step keeps object identity
  assert.equal(updated?.candidates[1], detail.candidates[1]);

  // No-op returns the exact same RunDetail reference
  assert.equal(withCandidateTags(detail, ['c2'], { add: ['t2'], remove: [] }, scheme), detail);
  assert.equal(withCandidateTags(undefined, ['c1'], { add: ['t1'], remove: [] }, scheme), undefined);
});

test('patchCandidateTags reconciles from server response while skipping in-flight steps', () => {
  const detail = {
    candidates: [step('c1', ['t1']), step('c2', ['t4'])],
  } as unknown as RunDetail;

  const patched = patchCandidateTags(detail, { c1: ['t2'], c2: ['t4', 't5'] }, new Set(['c2']));
  assert.deepEqual(
    patched?.candidates.map((candidate) => candidate.tags),
    [['t2'], ['t4']],
  );
  // Identical response keeps reference
  assert.equal(patchCandidateTags(detail, { c1: ['t1'] }), detail);
});

test('findTag resolves unique names, qualified names, ambiguous names and unknown names', () => {
  // Unique tag ignoring case
  const foundReel = findTag(scheme, 'REEL');
  assert.equal(foundReel.kind, 'found');
  if (foundReel.kind === 'found') {
    assert.equal(foundReel.dimension.id, 'd1');
    assert.equal(foundReel.tag.id, 't1');
  }

  // Qualified tag ignoring case
  const qualified = findTag(scheme, 'Type of Post: Other');
  assert.equal(qualified.kind, 'found');
  if (qualified.kind === 'found') {
    assert.equal(qualified.dimension.id, 'd1');
    assert.equal(qualified.tag.id, 't3');
  }

  const qualifiedGesture = findTag(scheme, 'gesture: other');
  assert.equal(qualifiedGesture.kind, 'found');
  if (qualifiedGesture.kind === 'found') {
    assert.equal(qualifiedGesture.dimension.id, 'd2');
    assert.equal(qualifiedGesture.tag.id, 't6');
  }

  // Ambiguous name says which dimensions have it
  const ambiguous = findTag(scheme, 'other');
  assert.equal(ambiguous.kind, 'ambiguous');
  if (ambiguous.kind === 'ambiguous') {
    assert.deepEqual(
      ambiguous.dimensions.map((d) => d.name),
      ['type of post', 'gesture'],
    );
    assert.ok(ambiguous.problem.includes('type of post'));
    assert.ok(ambiguous.problem.includes('gesture'));
  }

  // Unknown tag explains how to make it
  const unknown = findTag(scheme, 'carousel');
  assert.equal(unknown.kind, 'unknown');
  if (unknown.kind === 'unknown') {
    assert.ok(unknown.problem.includes('/new tag'));
    assert.ok(unknown.problem.includes('carousel'));
  }

  // Unknown tag inside a known dimension gives the exact /new tag command
  const unknownInDim = findTag(scheme, 'type of post: carousel');
  assert.equal(unknownInDim.kind, 'unknown');
  if (unknownInDim.kind === 'unknown') {
    assert.ok(unknownInDim.problem.includes('/new tag type of post: carousel'));
  }

  // Unknown dimension suggests /new dimension
  const unknownDim = findTag(scheme, 'mood: happy');
  assert.equal(unknownDim.kind, 'unknown');
  if (unknownDim.kind === 'unknown') {
    assert.ok(unknownDim.problem.includes('/new dimension mood'));
  }

  // Empty scheme tells how to set one up
  const empty = findTag({ dimensions: [] }, 'reel');
  assert.equal(empty.kind, 'unknown');
  if (empty.kind === 'unknown') {
    assert.ok(empty.problem.includes('/new dimension'));
  }
});

test('tagCommandChoices disambiguates duplicate tag names across dimensions', () => {
  const choices = tagCommandChoices(scheme);
  const suggested = choices.filter((choice) => choice.suggest !== false);
  assert.deepEqual(
    suggested.map((choice) => choice.value),
    ['reel', 'story', 'type of post: other', 'tap', 'scroll', 'gesture: other'],
  );
  // Unique tags still have hidden qualified aliases so typing "type of post: reel" matches
  const hidden = choices.filter((choice) => choice.suggest === false).map((choice) => choice.value);
  assert.ok(hidden.includes('type of post: reel'));
});

test('filterCodingScheme filters tags and offers add targets only where missing', () => {
  const reelFilter = filterCodingScheme(scheme, 'reel');
  assert.deepEqual(
    reelFilter.groups.map(({ dimension, tags }) => [dimension.name, tags.map((t) => t.name)]),
    [['type of post', ['reel']]],
  );
  // "reel" exists in type of post, so only gesture offers to add it
  assert.deepEqual(
    reelFilter.addTargets.map(({ dimension, tagName }) => [dimension.name, tagName]),
    [['gesture', 'reel']],
  );

  // Qualified filter narrows both matches and add target to that dimension
  const qualified = filterCodingScheme(scheme, 'type of post: carousel');
  assert.deepEqual(qualified.groups, []);
  assert.deepEqual(
    qualified.addTargets.map(({ dimension, tagName }) => [dimension.name, tagName]),
    [['type of post', 'carousel']],
  );

  // Semicolon is refused
  const semicolon = filterCodingScheme(scheme, 'a;b');
  assert.deepEqual(semicolon.addTargets, []);
  assert.ok(semicolon.addProblem?.includes(';'));
});

test('validateDimensionName, validateTagName and parseNewTagArg enforce length, semicolon and uniqueness', () => {
  assert.deepEqual(validateDimensionName(scheme, '  platform  '), { name: 'platform' });
  assert.ok('problem' in validateDimensionName(scheme, 'Type Of Post'));
  assert.ok('problem' in validateDimensionName(scheme, 'a'.repeat(61)));
  assert.deepEqual(validateDimensionName(scheme, 'Type Of Post', 'd1'), { name: 'Type Of Post' });

  assert.deepEqual(validateTagName(scheme.dimensions[0], 'carousel'), { name: 'carousel' });
  assert.ok('problem' in validateTagName(scheme.dimensions[0], 'REEL'));
  assert.ok('problem' in validateTagName(scheme.dimensions[0], 'bad;tag'));
  assert.ok('problem' in validateTagName(scheme.dimensions[0], 'x'.repeat(81)));

  const parsed = parseNewTagArg(scheme, 'gesture: pinch');
  assert.ok('dimension' in parsed);
  if ('dimension' in parsed) {
    assert.equal(parsed.dimension.id, 'd2');
    assert.equal(parsed.name, 'pinch');
  }
  assert.ok('problem' in parseNewTagArg(scheme, 'no colon here'));
  assert.ok('problem' in parseNewTagArg(scheme, 'gesture: tap'));
  assert.equal(DESCRIPTION_MAX, 500);
});

test('isEditableElement treats text inputs, textareas, selects and contentEditable as editable, but not checkboxes or buttons', () => {
  const el = (props: Record<string, unknown>) => props as unknown as EventTarget;
  assert.equal(isEditableElement(el({ tagName: 'INPUT', type: 'checkbox' })), false);
  assert.equal(isEditableElement(el({ tagName: 'INPUT', type: 'button' })), false);
  assert.equal(isEditableElement(el({ tagName: 'INPUT', type: 'submit' })), false);
  assert.equal(isEditableElement(el({ tagName: 'INPUT', type: 'reset' })), false);
  assert.equal(isEditableElement(el({ tagName: 'INPUT', type: 'text' })), true);
  assert.equal(isEditableElement(el({ tagName: 'INPUT', type: 'search' })), true);
  assert.equal(isEditableElement(el({ tagName: 'INPUT', type: 'range' })), true);
  assert.equal(isEditableElement(el({ tagName: 'TEXTAREA' })), true);
  assert.equal(isEditableElement(el({ tagName: 'SELECT' })), true);
  assert.equal(isEditableElement(el({ tagName: 'DIV', isContentEditable: true })), true);
  assert.equal(isEditableElement(el({ tagName: 'BUTTON' })), false);
  assert.equal(isEditableElement(null), false);
});

test('dragTargetIndex and dragChangesOrder handle first, last, up, down, past ends, single item and gaps', () => {
  // Four rows of height 20 with 10 px gaps between them: midpoints at 10, 40, 70, 100.
  const boxes: RowBox[] = [
    { top: 0, bottom: 20 },
    { top: 30, bottom: 50 },
    { top: 60, bottom: 80 },
    { top: 90, bottom: 110 },
  ];

  // Dragging first item (0) downwards: gap 0–1 (y=25) changes nothing; past midpoint of row 1 lands at 1; past bottom lands at 3.
  assert.equal(dragTargetIndex(boxes, 0, -50), 0);
  assert.equal(dragTargetIndex(boxes, 0, 5), 0);
  assert.equal(dragTargetIndex(boxes, 0, 25), 0);
  assert.equal(dragChangesOrder(0, dragTargetIndex(boxes, 0, 25)), false);
  assert.equal(dragTargetIndex(boxes, 0, 45), 1);
  assert.equal(dragChangesOrder(0, dragTargetIndex(boxes, 0, 45)), true);
  assert.equal(dragTargetIndex(boxes, 0, 55), 1); // gap between row 1 and row 2
  assert.equal(dragTargetIndex(boxes, 0, 85), 2); // gap between row 2 and row 3
  assert.equal(dragTargetIndex(boxes, 0, 105), 3);
  assert.equal(dragTargetIndex(boxes, 0, 500), 3);

  // Dragging last item (3) upwards: gap 2–3 (y=85) changes nothing; above midpoint of row 2 lands at 2; past top lands at 0.
  assert.equal(dragTargetIndex(boxes, 3, 500), 3);
  assert.equal(dragTargetIndex(boxes, 3, 85), 3);
  assert.equal(dragChangesOrder(3, dragTargetIndex(boxes, 3, 85)), false);
  assert.equal(dragTargetIndex(boxes, 3, 65), 2);
  assert.equal(dragTargetIndex(boxes, 3, 55), 2); // gap between row 1 and row 2
  assert.equal(dragTargetIndex(boxes, 3, 25), 1); // gap between row 0 and row 1
  assert.equal(dragTargetIndex(boxes, 3, 5), 0);
  assert.equal(dragTargetIndex(boxes, 3, -50), 0);

  // Dragging a middle item (1): both adjacent gaps (25 and 55) map back to 1 (no change).
  assert.equal(dragTargetIndex(boxes, 1, 25), 1);
  assert.equal(dragTargetIndex(boxes, 1, 55), 1);
  assert.equal(dragTargetIndex(boxes, 1, 5), 0);
  assert.equal(dragTargetIndex(boxes, 1, 75), 2);
  assert.equal(dragTargetIndex(boxes, 1, 105), 3);

  // Tall sections (e.g. dimensions) still decide by each section's midpoint.
  const tall: RowBox[] = [
    { top: 0, bottom: 200 },
    { top: 214, bottom: 414 },
  ];
  assert.equal(dragTargetIndex(tall, 0, 310), 0); // above midpoint 314 of section 1
  assert.equal(dragTargetIndex(tall, 0, 320), 1); // below midpoint 314 of section 1

  // Single item never moves.
  assert.equal(dragTargetIndex([{ top: 0, bottom: 20 }], 0, -100), 0);
  assert.equal(dragTargetIndex([{ top: 0, bottom: 20 }], 0, 100), 0);
  assert.equal(dragChangesOrder(0, 0), false);
});

test('moveDimensionInScheme and moveTagInScheme reorder optimistically and preserve untouched object references', () => {
  const movedDim = moveDimensionInScheme(scheme, 'd1', 1);
  assert.deepEqual(
    movedDim.dimensions.map((d) => d.id),
    ['d2', 'd1'],
  );
  assert.equal(movedDim.dimensions[0], scheme.dimensions[1]);
  assert.equal(movedDim.dimensions[1], scheme.dimensions[0]);
  // No-op returns exact same scheme reference
  assert.equal(moveDimensionInScheme(scheme, 'd1', 0), scheme);
  assert.equal(moveDimensionInScheme(scheme, 'missing', 1), scheme);

  // Moving a tag keeps untouched dimensions and every tag object identical
  const movedTag = moveTagInScheme(scheme, 'd2', 't6', 0);
  assert.deepEqual(
    movedTag.dimensions[1].tags.map((t) => t.id),
    ['t6', 't4', 't5'],
  );
  assert.equal(movedTag.dimensions[0], scheme.dimensions[0]);
  assert.equal(movedTag.dimensions[1].tags[0], scheme.dimensions[1].tags[2]);
  assert.equal(movedTag.dimensions[1].tags[1], scheme.dimensions[1].tags[0]);
  assert.equal(movedTag.dimensions[1].tags[2], scheme.dimensions[1].tags[1]);
  // No-op returns exact same scheme reference
  assert.equal(moveTagInScheme(scheme, 'd2', 't4', 0), scheme);
  assert.equal(moveTagInScheme(scheme, 'd2', 'missing', 0), scheme);
});

test('isSchemeRefusal matches Error instances carrying status 404, 409 or 422', () => {
  const errWithStatus = (status: number) => Object.assign(new Error('refused'), { status });
  assert.equal(isSchemeRefusal(errWithStatus(404)), true);
  assert.equal(isSchemeRefusal(errWithStatus(409)), true);
  assert.equal(isSchemeRefusal(errWithStatus(422)), true);
  assert.equal(isSchemeRefusal(errWithStatus(400)), false);
  assert.equal(isSchemeRefusal(errWithStatus(401)), false);
  assert.equal(isSchemeRefusal(errWithStatus(500)), false);
  assert.equal(isSchemeRefusal(new Error('network error')), false);
  assert.equal(isSchemeRefusal({ status: 409 }), false);
  assert.equal(isSchemeRefusal(null), false);
});

test('clearIfUnchanged clears only when the field still holds exactly what was sent', () => {
  assert.equal(clearIfUnchanged('reel', 'reel'), '');
  assert.equal(clearIfUnchanged('  reel  ', '  reel  '), '');
  assert.equal(clearIfUnchanged('story', 'reel'), 'story');
  assert.equal(clearIfUnchanged('reel2', 'reel'), 'reel2');
  assert.equal(clearIfUnchanged('', 'reel'), '');
});

test('reconcileSavedDraft keeps text typed while saving and rebases it on the saved value', () => {
  // Unchanged field returns to untouched trimmed value.
  assert.deepEqual(reconcileSavedDraft('first ', 'first ', 'first'), {
    draft: 'first',
    base: 'first',
    typing: false,
  });
  // Clearing to empty while untouched also returns to untouched empty string.
  assert.deepEqual(reconcileSavedDraft('   ', '   ', ''), {
    draft: '',
    base: '',
    typing: false,
  });
  // Text typed while saving stays as an active draft compared against what just saved.
  assert.deepEqual(reconcileSavedDraft('first second', 'first', 'first'), {
    draft: 'first second',
    base: 'first',
    typing: true,
  });
  // Even editing back to an earlier value counts as typing against the newly saved description.
  assert.deepEqual(reconcileSavedDraft('old', 'first', 'first'), {
    draft: 'old',
    base: 'first',
    typing: true,
  });
});
