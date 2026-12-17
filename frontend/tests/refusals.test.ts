import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/api.ts';
import { GONE, isGone, isOutOfDate, refusalMessage, retryQuery } from '../src/lib/refusals.ts';

test('what someone else changed or deleted is out of date, other refusals are not', () => {
  assert.deepEqual([404, 409, 403, 422, 500].map((status) => isOutOfDate(new ApiError(status, ''))), [true, true, false, false, false]);
  assert.equal(isOutOfDate(new Error('no connection')), false);
  assert.equal(isGone(new ApiError(409, '')), false);
});

test('a deleted run is explained, other refusals keep the words of the server', () => {
  assert.equal(refusalMessage(new ApiError(404, 'Run not found')), `This was ${GONE}.`);
  assert.equal(refusalMessage(new ApiError(409, 'Renamed.')), 'Renamed.');
  assert.equal(refusalMessage(new Error('no connection')), 'no connection');
});

test('a clear answer is not asked for again, a fault is, three times', () => {
  assert.equal(retryQuery(0, new ApiError(404, '')), false);
  assert.equal(retryQuery(0, new ApiError(401, '')), false);
  assert.deepEqual([0, 2, 3].map((n) => retryQuery(n, new ApiError(502, ''))), [true, true, false]);
  assert.equal(retryQuery(1, new Error('no connection')), true);
});
