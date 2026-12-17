import assert from 'node:assert/strict';
import test from 'node:test';
import { scrollToGoOn, stepToGoOnFrom } from '../src/lib/stepPlace';

const steps = (...ids: string[]) => ids.map((id) => ({ id }));
const run = steps('a', 'b', 'c', 'd', 'e');

test('stepToGoOnFrom: stays on the step that was on top while it is shown', () => {
  assert.equal(stepToGoOnFrom(run, steps('a', 'c', 'e'), 'c')?.id, 'c');
});

test('stepToGoOnFrom: goes on to the next step shown', () => {
  assert.equal(stepToGoOnFrom(run, steps('a', 'd', 'e'), 'b')?.id, 'd');
});

test('stepToGoOnFrom: goes back to the last step shown when none comes after', () => {
  assert.equal(stepToGoOnFrom(run, steps('a', 'b'), 'd')?.id, 'b');
});

test('stepToGoOnFrom: has nowhere to go when no step is shown', () => {
  assert.equal(stepToGoOnFrom(run, [], 'c'), null);
});

test('stepToGoOnFrom: starts at the first step shown when the step is gone from the run', () => {
  assert.equal(stepToGoOnFrom(run, steps('b', 'd'), 'gone')?.id, 'b');
});

test('scrollToGoOn: goes where the step is', () => {
  assert.equal(scrollToGoOn(900, { startY: 200, endY: 4000 }), 900);
});

test('scrollToGoOn: does not go past the last steps', () => {
  assert.equal(scrollToGoOn(4400, { startY: 200, endY: 4000 }), 4000);
});

test('scrollToGoOn: never goes back up into the header of the run, also with few steps or none', () => {
  assert.equal(scrollToGoOn(50, { startY: 200, endY: 4000 }), 200);
  assert.equal(scrollToGoOn(900, { startY: 200, endY: 0 }), 200);
});
