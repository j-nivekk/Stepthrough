import assert from 'node:assert/strict';
import test from 'node:test';

import { ACTIVE_MS, activityAt } from '../src/lib/activity';
import { timeZoneLabel } from '../src/features/account/UsageReport';

test('a page is in use for one slot after the last sign of someone, and never while it is not in front', () => {
  const last = 1_000_000;
  assert.equal(activityAt(last + 1000, last, false), 'active');
  assert.equal(activityAt(last + ACTIVE_MS, last, false), 'active');
  assert.equal(activityAt(last + ACTIVE_MS + 1, last, false), 'idle');
  assert.equal(activityAt(last + 1000, last, true), 'hidden');
});

test('the time zone the reports are in, as an offset from UTC', () => {
  assert.equal(timeZoneLabel(60), 'UTC+1');
  assert.equal(timeZoneLabel(0), 'UTC');
  assert.equal(timeZoneLabel(-300), 'UTC-5');
  assert.equal(timeZoneLabel(345), 'UTC+5:45');
});
