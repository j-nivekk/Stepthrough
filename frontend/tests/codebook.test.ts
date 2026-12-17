import assert from 'node:assert/strict';
import test from 'node:test';

import {
  blockedDifferenceText,
  checkSummaryLine,
  choosableDifferences,
  describeDifferenceLabel,
  describeFilled,
  describeMissing,
  describeNewDimension,
  describeNewTags,
  formatDifferenceValue,
  formatImportedStatus,
  formatProblem,
  isFileReadError,
  noChangesMessage,
  pluralCount,
  reconcileChoices,
  renamedHint,
  wouldImportChange,
} from '../src/lib/codebook';
import type { CodebookCheck, CodebookDifference } from '../src/types';

function emptyCheck(overrides: Partial<CodebookCheck> = {}): CodebookCheck {
  return {
    dimension_count: 0,
    tag_count: 0,
    problems: [],
    guessed_encoding: false,
    ignored_columns: [],
    seen: 'abc123',
    new_dimensions: [],
    new_tags: [],
    filled: [],
    differences: [],
    missing: [],
    ...overrides,
  };
}

test('pluralCount, formatProblem and checkSummaryLine handle singular, plural and row numbers', () => {
  assert.equal(pluralCount(0, 'step', 'steps'), '0 steps');
  assert.equal(pluralCount(1, 'step', 'steps'), '1 step');
  assert.equal(pluralCount(2, 'step', 'steps'), '2 steps');

  assert.equal(formatProblem({ row: 5, message: 'Tag names cannot contain semicolons.' }), 'row 5: tag names cannot contain semicolons.');
  assert.equal(
    formatProblem({ row: 7, message: 'Another description of “Gesture” than in row 4.' }),
    'row 7: another description of “Gesture” than in row 4.',
  );
  assert.equal(formatProblem({ row: null, message: 'The file has no dimensions.' }), 'the file has no dimensions.');

  assert.equal(
    checkSummaryLine('study.csv', emptyCheck({ dimension_count: 1, tag_count: 1 })),
    'study.csv: 1 dimension, 1 tag. nothing has changed yet.',
  );
  assert.equal(
    checkSummaryLine('study.csv', emptyCheck({ dimension_count: 3, tag_count: 12 })),
    'study.csv: 3 dimensions, 12 tags. nothing has changed yet.',
  );
});

test('describeNewDimension, describeNewTags and describeFilled format plain sentences', () => {
  assert.equal(
    describeNewDimension({ name: 'finished', tags_per_step: 'one', tags: ['yes', 'no', 'unclear'] }),
    'new dimension, one tag per step, 3 tags',
  );
  assert.equal(
    describeNewDimension({ name: 'gesture', tags_per_step: 'several', tags: ['tap'] }),
    'new dimension, several tags per step, 1 tag',
  );
  assert.equal(
    describeNewDimension({ name: 'empty', tags_per_step: 'several', tags: [] }),
    'new dimension, several tags per step, no tags',
  );

  assert.equal(describeNewTags({ dimension: 'gesture', tags: ['pinch'] }), '1 new tag: pinch');
  assert.equal(
    describeNewTags({ dimension: 'gesture', tags: ['double tap', 'pinch'] }),
    '2 new tags: double tap, pinch',
  );

  assert.equal(
    describeFilled({ dimension: 'gesture', tag: null, field: 'description', value: 'what the hand does' }),
    'description of gesture: what the hand does',
  );
  assert.equal(
    describeFilled({ dimension: 'type of post', tag: null, field: 'short_name', value: 'post' }),
    'short name of type of post: post',
  );
  assert.equal(
    describeFilled({ dimension: 'type of post', tag: 'video', field: 'description', value: 'a video that plays' }),
    'description of video in type of post: a video that plays',
  );
});

test('differences: labels, values, blocked text, choosable filter and reconcileChoices', () => {
  const descDiff: CodebookDifference = {
    key: 'd1:description',
    dimension: 'type of post',
    tag: null,
    field: 'description',
    current: 'old',
    from_file: 'new',
    blocked_by_steps: 0,
  };
  const tpsBlocked: CodebookDifference = {
    key: 'd2:tags_per_step',
    dimension: 'gesture',
    tag: null,
    field: 'tags_per_step',
    current: 'several',
    from_file: 'one',
    blocked_by_steps: 3,
  };
  const tpsBlockedOne: CodebookDifference = {
    ...tpsBlocked,
    blocked_by_steps: 1,
  };
  const nameDiff: CodebookDifference = {
    key: 'd2:name',
    dimension: 'gesture',
    tag: null,
    field: 'name',
    current: 'gesture',
    from_file: 'Gesture',
    blocked_by_steps: 0,
  };
  const tagNameDiff: CodebookDifference = {
    key: 't1:name',
    dimension: 'gesture',
    tag: 'tap',
    field: 'name',
    current: 'tap',
    from_file: 'Tap',
    blocked_by_steps: 0,
  };

  assert.equal(describeDifferenceLabel(descDiff), 'description of type of post');
  assert.equal(describeDifferenceLabel(tpsBlocked), 'tags per step in gesture');
  assert.equal(describeDifferenceLabel(nameDiff), 'name of gesture');
  assert.equal(describeDifferenceLabel(tagNameDiff), 'name of tap in gesture');

  assert.equal(formatDifferenceValue(tpsBlocked, 'current'), 'several tags per step');
  assert.equal(formatDifferenceValue(tpsBlocked, 'from_file'), 'one tag per step');
  assert.equal(formatDifferenceValue(descDiff, 'from_file'), 'new');

  assert.equal(blockedDifferenceText(tpsBlocked), 'the file has one tag per step, but 3 steps have several, so this stays as it is.');
  assert.equal(blockedDifferenceText(tpsBlockedOne), 'the file has one tag per step, but 1 step has several, so this stays as it is.');

  const check = emptyCheck({ differences: [descDiff, tpsBlocked, nameDiff] });
  assert.deepEqual(
    choosableDifferences(check).map((d) => d.key),
    ['d1:description', 'd2:name'],
  );

  // Reconciling after a 409 re-check drops gone or newly blocked keys and keeps valid ones.
  const kept = reconcileChoices(check, new Set(['d1:description', 'd2:tags_per_step', 'gone:description']));
  assert.deepEqual([...kept], ['d1:description']);
});

test('describeMissing says what stays and on how many steps it is', () => {
  const missing = (tag: string | null, step_count: number) =>
    describeMissing({ dimension: 'gesture', tag, step_count, maybe_renamed: true });
  assert.deepEqual(missing(null, 4), { name: 'gesture', usage: 'on 4 steps' });
  assert.deepEqual(missing('tap', 1), { name: 'gesture: tap', usage: 'on 1 step' });
  assert.deepEqual(missing('pinch', 0), { name: 'gesture: pinch', usage: null });
});

test('renamedHint is said once, and only when something in the file can be a new name', () => {
  const item = (step_count: number, maybe_renamed: boolean) =>
    ({ dimension: 'gesture', tag: 'tap', step_count, maybe_renamed });
  assert.equal(renamedHint([]), null);
  assert.equal(renamedHint([item(4, false)]), null);
  assert.equal(renamedHint([item(0, true)]), 'renamed this in the file? rename it here instead.');
  assert.equal(
    renamedHint([item(0, true), item(4, true)]),
    'renamed one of these in the file? rename it here instead, so the steps that have it keep it.',
  );
});

test('wouldImportChange, noChangesMessage and formatImportedStatus cover every combination', () => {
  const identical = emptyCheck({ dimension_count: 2, tag_count: 5 });
  assert.equal(wouldImportChange(identical, new Set()), false);
  assert.equal(noChangesMessage(identical), 'this project already has everything in the file.');

  const onlyDiff = emptyCheck({
    dimension_count: 1,
    tag_count: 1,
    differences: [
      {
        key: 'd1:description',
        dimension: 'post',
        tag: null,
        field: 'description',
        current: 'old',
        from_file: 'new',
        blocked_by_steps: 0,
      },
    ],
  });
  assert.equal(noChangesMessage(onlyDiff), null);
  assert.equal(wouldImportChange(onlyDiff, new Set()), false);
  assert.equal(wouldImportChange(onlyDiff, new Set(['d1:description'])), true);

  const rich = emptyCheck({
    dimension_count: 2,
    tag_count: 8,
    new_dimensions: [{ name: 'mood', tags_per_step: 'one', tags: ['a', 'b', 'c', 'd', 'e'] }],
    new_tags: [{ dimension: 'gesture', tags: ['double tap', 'pinch'] }],
    filled: [{ dimension: 'gesture', tag: null, field: 'description', value: 'hand move' }],
    differences: [
      {
        key: 'd1:name',
        dimension: 'gesture',
        tag: null,
        field: 'name',
        current: 'gesture',
        from_file: 'Gesture',
        blocked_by_steps: 0,
      },
    ],
  });
  assert.equal(wouldImportChange(rich, new Set()), true);
  assert.equal(
    formatImportedStatus('my-codebook.csv', rich, new Set(['d1:name'])),
    'imported my-codebook.csv: 1 dimension and 7 tags added, 2 texts changed',
  );
  assert.equal(
    formatImportedStatus('my-codebook.csv', rich, new Set()),
    'imported my-codebook.csv: 1 dimension and 7 tags added, 1 text changed',
  );

  const onlySetting = emptyCheck({
    differences: [
      {
        key: 'd1:tags_per_step',
        dimension: 'gesture',
        tag: null,
        field: 'tags_per_step',
        current: 'one',
        from_file: 'several',
        blocked_by_steps: 0,
      },
    ],
  });
  assert.equal(
    formatImportedStatus('s.csv', onlySetting, new Set(['d1:tags_per_step'])),
    'imported s.csv: 1 setting changed',
  );
});

test('isFileReadError detects NotReadableError without matching ordinary errors', () => {
  assert.equal(isFileReadError(new DOMException('cannot read', 'NotReadableError')), true);
  assert.equal(isFileReadError(Object.assign(new Error('changed'), { name: 'NotReadableError' })), true);
  assert.equal(isFileReadError(new DOMException('aborted', 'AbortError')), false);
  assert.equal(isFileReadError(new Error('network')), false);
  assert.equal(isFileReadError(null), false);
});
