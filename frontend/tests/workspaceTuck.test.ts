import assert from 'node:assert/strict';
import test from 'node:test';

import { scrolledIntoReview } from '../src/lib/workspaceTuck';

const past = { workspaceBottom: -20, reviewTop: 8, windowHeight: 800, atEnd: false, seen: true };

test('the workspace tucks away once it is scrolled past, into the review', () => {
  assert.equal(scrolledIntoReview(past), true);
  assert.equal(scrolledIntoReview({ ...past, workspaceBottom: 0, reviewTop: 28 }), true);
});

test('it stays while any of it is in the window, as right after a click on a run', () => {
  assert.equal(scrolledIntoReview({ ...past, workspaceBottom: 530, reviewTop: 558 }), false);
  assert.equal(scrolledIntoReview({ ...past, workspaceBottom: 1, reviewTop: 29 }), false);
});

test('a run with few steps ends the page before that: its last part may still be in the window there', () => {
  const end = { ...past, workspaceBottom: 78, reviewTop: 106, atEnd: true };
  assert.equal(scrolledIntoReview(end), true);
  assert.equal(scrolledIntoReview({ ...end, atEnd: false }), false);
  // a page that hardly scrolls: most of the workspace is still in use
  assert.equal(scrolledIntoReview({ ...end, workspaceBottom: 480, reviewTop: 508 }), false);
});

test('it stays while something between it and the review has the window, such as the video preview', () => {
  assert.equal(scrolledIntoReview({ ...past, reviewTop: 720 }), false);
  assert.equal(scrolledIntoReview({ ...past, reviewTop: 300 }), true);
});

test('opened from further down, it stays until it has been seen', () => {
  assert.equal(scrolledIntoReview({ ...past, seen: false }), false);
});
