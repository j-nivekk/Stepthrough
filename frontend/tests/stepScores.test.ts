import assert from 'node:assert/strict';
import test from 'node:test';

import { formatSeconds, screenLinkTooltip, stepDetailRows, stepScoreRows } from '../src/lib/stepScores';
import type { CandidateFrame } from '../src/types';

function candidate(more: Partial<CandidateFrame> = {}): CandidateFrame {
  return {
    id: 'c1',
    run_id: 'r1',
    recording_id: 'rec1',
    detector_index: 1,
    candidate_origin: 'detected',
    timestamp_ms: 1000,
    timestamp_tc: '00:00:01.000',
    image_path: 'frame.png',
    image_url: '/frame.png',
    scene_score: 0.42,
    status: 'accepted',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...more,
  };
}

test('stepScoreRows returns only change for a step without breakdown or similarity', () => {
  const rows = stepScoreRows(candidate({ scene_score: 0.5 }));
  assert.deepEqual(
    rows.map(({ label, value }) => [label, value]),
    [['change', '0.50']],
  );
  assert.ok(rows[0].title.length > 0);
});

test('stepScoreRows formats breakdown values, shows times in seconds, and respects conditions', () => {
  const rows = stepScoreRows(
    candidate({
      scene_score: 0.75,
      text_state: 'read',
      similarity_distance: 0.123,
      score_breakdown: {
        visual: 0.75,
        text: 0.333,
        motion: 0.12,
        transition_type: 'scroll',
        chrome_change: 0.05,
        content_change: 0.81,
        scroll_dy: -240.4,
        scroll_confidence: 0.88,
        dwell_before_ms: 1500,
        dwell_after_ms: 12400,
        grouped_states: 3,
        changed_regions: [
          { x: 0, y: 0, width: 100, height: 100, score: 0.9 },
          { x: 100, y: 0, width: 100, height: 100, score: 0.5 },
        ],
      },
    }),
  );

  assert.deepEqual(
    rows.map(({ label, value }) => [label, value]),
    [
      ['change', '0.75'],
      ['visual', '0.75'],
      ['text', '0.33'],
      ['motion', '0.12'],
      ['type', 'scroll'],
      ['chrome', '0.05'],
      ['content', '0.81'],
      ['scroll y', '-240.4'],
      ['scroll conf', '0.88'],
      ['dwell before', '1.5 s'],
      ['on screen', '12 s'],
      ['grouped', '3 states'],
      ['changed regions', '2'],
      ['similarity', '0.12'],
    ],
  );

  // Every row has a plain-words lowercase title without em dashes or chains of middle dots.
  for (const row of rows) {
    assert.ok(row.title.length > 0, `missing title for ${row.label}`);
    assert.equal(row.title, row.title.toLowerCase(), `title should be lowercase: ${row.title}`);
    assert.ok(!row.title.includes('—'), `no em dashes in ${row.title}`);
    assert.ok(!row.title.includes('·'), `no middle dots in ${row.title}`);
  }
});

test('stepScoreRows omits text when not read, omits grouped when 1, and uses dwell after without grouped_states', () => {
  const rows = stepScoreRows(
    candidate({
      text_state: 'waiting',
      score_breakdown: {
        visual: 0.2,
        text: 0.9,
        motion: 0.0,
        scroll_dy: 12.5,
        dwell_after_ms: 800,
        grouped_states: null,
        changed_regions: [],
      },
    }),
  );

  assert.deepEqual(
    rows.map(({ label, value }) => [label, value]),
    [
      ['change', '0.42'],
      ['visual', '0.20'],
      ['motion', '0.00'],
      ['scroll y', '+12.5'],
      ['dwell after', formatSeconds(800)],
      ['changed regions', '0'],
    ],
  );
  assert.ok(!rows.some((row) => row.label === 'text'));
  assert.ok(!rows.some((row) => row.label === 'grouped'));

  // grouped_states === 1 switches label to "on screen" without adding a "grouped" row.
  const singleGrouped = stepScoreRows(
    candidate({
      score_breakdown: {
        visual: 0.2,
        text: 0,
        motion: 0,
        dwell_after_ms: 2500,
        grouped_states: 1,
        changed_regions: [],
      },
    }),
  );
  assert.ok(singleGrouped.some((row) => row.label === 'on screen' && row.value === '2.5 s'));
  assert.ok(!singleGrouped.some((row) => row.label === 'grouped'));
});

test('stepDetailRows lists status, candidate and screen only where they apply', () => {
  const acceptedFull = stepDetailRows(candidate({ status: 'accepted' }), {
    candidateIndex: 2,
    screen: { index: 3, title: 'Home' },
  });
  assert.deepEqual(
    acceptedFull.map(({ label, value, opensPathway, tone }) => ({ label, value, opensPathway, tone })),
    [
      { label: 'status', value: 'accepted', opensPathway: undefined, tone: 'accepted' },
      { label: 'candidate', value: '2', opensPathway: undefined, tone: undefined },
      { label: 'screen', value: '3', opensPathway: true, tone: undefined },
    ],
  );
  assert.equal(acceptedFull[2].linkTitle, 'screen 3, Home in the pathway, click to open');

  // Default screen title does not repeat "Screen 3".
  const defaultTitle = stepDetailRows(candidate({ status: 'accepted' }), {
    candidateIndex: 5,
    screen: { index: 3, title: 'Screen 3' },
  });
  assert.equal(defaultTitle[2].linkTitle, 'screen 3 in the pathway, click to open');
  assert.equal(screenLinkTooltip({ index: 3, title: 'Profile' }), 'screen 3, Profile in the pathway, click to open');
  assert.equal(screenLinkTooltip({ index: 3, title: 'Screen 3' }), 'screen 3 in the pathway, click to open');

  // Accepted step without pathway screen or candidate index omits those rows.
  assert.deepEqual(
    stepDetailRows(candidate({ status: 'accepted' }), { candidateIndex: 4 }).map(({ label, value }) => [label, value]),
    [
      ['status', 'accepted'],
      ['candidate', '4'],
    ],
  );
  assert.deepEqual(
    stepDetailRows(candidate({ status: 'accepted' })).map(({ label, value }) => [label, value]),
    [['status', 'accepted']],
  );

  // Pending and rejected steps never show candidate or screen rows, even if context is passed.
  const rejected = stepDetailRows(candidate({ status: 'rejected' }), {
    candidateIndex: 9,
    screen: { index: 1, title: 'Screen 1' },
  });
  assert.deepEqual(
    rejected.map(({ label, value, tone }) => ({ label, value, tone })),
    [{ label: 'status', value: 'rejected', tone: 'rejected' }],
  );

  const pending = stepDetailRows(candidate({ status: 'pending' }), { candidateIndex: 9 });
  assert.deepEqual(
    pending.map(({ label, value, tone }) => ({ label, value, tone })),
    [{ label: 'status', value: 'pending', tone: undefined }],
  );

  for (const row of [...acceptedFull, ...rejected, ...pending]) {
    assert.ok(row.title.length > 0, `missing title for ${row.label}`);
    assert.equal(row.title, row.title.toLowerCase(), `title should be lowercase: ${row.title}`);
    assert.ok(!row.title.includes('—'), `no em dashes in ${row.title}`);
    assert.ok(!row.title.includes('·'), `no middle dots in ${row.title}`);
  }
});
