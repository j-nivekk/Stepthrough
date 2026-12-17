import assert from 'node:assert/strict';
import test from 'node:test';

import { runLights } from '../src/lib/runLights';

test('a working run lights the work it is at, with what is done before it', () => {
  assert.deepEqual(runLights({ status: 'running', progress: 0.04 }), {
    label: 'preparing the video',
    lights: ['working', 'off', 'off', 'off'],
  });
  assert.deepEqual(runLights({ status: 'running', progress: 0.1 })?.lights, ['done', 'working', 'off', 'off']);
  assert.deepEqual(runLights({ status: 'running', progress: 0.46 })?.lights, ['done', 'working', 'off', 'off']);
  assert.deepEqual(runLights({ status: 'running', progress: 0.511 })?.lights, ['done', 'done', 'working', 'off']);
  assert.deepEqual(runLights({ status: 'running', progress: 0.92 }), {
    label: 'comparing the screens',
    lights: ['done', 'done', 'done', 'working'],
  });
});

test('a queued run waits, a failed one shows where it stopped', () => {
  assert.deepEqual(runLights({ status: 'queued', progress: 0 }), {
    label: 'waiting for its turn',
    lights: ['waiting', 'off', 'off', 'off'],
  });
  assert.deepEqual(runLights({ status: 'failed', progress: 0.3 }), {
    label: 'failed while looking for still screens',
    lights: ['done', 'failed', 'off', 'off'],
  });
});

test('a run that is done or was ended has no lights', () => {
  assert.equal(runLights({ status: 'completed', progress: 1 }), null);
  assert.equal(runLights({ status: 'cancelled', progress: 0.5 }), null);
});
