import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPathwayView, pathwayDisplaySummary } from '../src/lib/pathwayView';

test('the display button says what the figure shows differently from how it starts', () => {
  assert.equal(pathwayDisplaySummary(defaultPathwayView, true), 'default');
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, notes: 'key', times: false }, true), 'notes in a key, no times');
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, notes: 'hidden' }, false), 'no notes');
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, caption: false }, false), 'no title or legend');
  // more than two changes are counted, so the button stays short beside the other controls
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, notes: 'hidden', times: false, caption: false }, false), '3 changes');
  // what the view and the size do is in their own controls
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, detail: 'steps', zoom: 0.5 }, true), 'default');
});

test('detours are only mentioned on a pathway that has some', () => {
  const leftOut = { ...defaultPathwayView, countDetours: false };
  assert.equal(pathwayDisplaySummary(leftOut, true), 'detours left out');
  assert.equal(pathwayDisplaySummary(leftOut, false), 'default');
});
