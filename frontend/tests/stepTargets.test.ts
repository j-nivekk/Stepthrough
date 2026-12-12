import assert from 'node:assert/strict';
import test from 'node:test';

import { buildStepCommandPreview, bulkDecisionConfirm, describeResolvedTargets, resolveStepTargets } from '../src/lib/stepTargets';
import { reviewNumbers } from '../src/lib/stepNumbers';
import type { AcceptedStep, CandidateFrame, CandidateStatus, Pathway } from '../src/types';

const makeCandidate = (detectorIndex: number, status: CandidateStatus = 'accepted', label = 'navigation') =>
  ({
    id: `cand-${detectorIndex}`,
    detector_index: detectorIndex,
    status,
    timestamp_ms: detectorIndex * 1000,
    timestamp_tc: `00:00:0${detectorIndex}.000`,
    image_url: `/media/frame-${detectorIndex}.png`,
    score_breakdown: { transition_type: label },
  }) as CandidateFrame;

const makeAccepted = (items: Array<[string, number]>): AcceptedStep[] =>
  items.map(([source_candidate_id, step_index]) => ({ source_candidate_id, step_index }) as AcceptedStep);

function fixture() {
  // Opening screen (c0) + 5 steps, with cand-3 rejected so step numbers diverge from candidate codes.
  // Accepted steps:
  //   cand-1 -> step 0 (start), path_step '0', Screen 1
  //   cand-2 -> step 1, path_step '1', Screen 2
  //   cand-3 -> rejected (c2)
  //   cand-4 -> step 2, path_step '1a' (detour), Screen 3
  //   cand-5 -> step 3, path_step '1b' (detour), Screen 3
  //   cand-6 -> step 4, path_step '2' (main way), Screen 4
  const candidates = [
    makeCandidate(1, 'accepted', 'opening_screen'),
    makeCandidate(2, 'accepted'),
    makeCandidate(3, 'rejected'),
    makeCandidate(4, 'accepted'),
    makeCandidate(5, 'accepted'),
    makeCandidate(6, 'accepted'),
  ];
  const acceptedSteps = makeAccepted([
    ['cand-1', 0],
    ['cand-2', 1],
    ['cand-4', 2],
    ['cand-5', 3],
    ['cand-6', 4],
  ]);
  const pathway = {
    steps: [
      { step_id: 'step-000', step_index: 0, path_step: '0', detour: false, screen_id: 'scr-1', source_candidate_id: 'cand-1' },
      { step_id: 'step-001', step_index: 1, path_step: '1', detour: false, screen_id: 'scr-2', source_candidate_id: 'cand-2' },
      { step_id: 'step-002', step_index: 2, path_step: '1a', detour: true, screen_id: 'scr-3', source_candidate_id: 'cand-4' },
      { step_id: 'step-003', step_index: 3, path_step: '1b', detour: true, screen_id: 'scr-3', source_candidate_id: 'cand-5' },
      { step_id: 'step-004', step_index: 4, path_step: '2', detour: false, screen_id: 'scr-4', source_candidate_id: 'cand-6' },
    ],
    screens: [
      { id: 'scr-1', index: 1, title: 'Screen 1', image_step_id: 'step-000', visits: [{ step_ids: ['step-000'] }] },
      { id: 'scr-2', index: 2, title: 'Feed', image_step_id: 'step-001', visits: [{ step_ids: ['step-001'] }] },
      { id: 'scr-3', index: 3, title: 'Screen 3', image_step_id: 'step-002', visits: [{ step_ids: ['step-002', 'step-003'] }] },
      { id: 'scr-4', index: 4, title: 'Checkout', image_step_id: 'step-004', visits: [{ step_ids: ['step-004'] }] },
    ],
  } as unknown as Pathway;
  const numbers = reviewNumbers(candidates, acceptedSteps);
  return { candidates, acceptedSteps, pathway, numbers };
}

test('resolves screens (s#), immutable candidates (c#), detour labels (1a), and plain steps consistently', () => {
  const ctx = fixture();

  // Screen target expands to all stacked steps on that screen.
  const s3 = resolveStepTargets('s3', ctx);
  assert.ok(!('problem' in s3));
  assert.deepEqual(s3.steps.map((s) => s.id), ['cand-4', 'cand-5']);
  assert.equal(s3.onlyScreens, true);
  assert.equal(describeResolvedTargets(s3, ctx.candidates, ctx.numbers), 'Screen 3: 2 steps (candidates 3–4)');

  // Immutable candidate code reaches rejected candidates even after renumbering.
  const c2 = resolveStepTargets('c2', ctx);
  assert.ok(!('problem' in c2));
  assert.deepEqual(c2.steps.map((s) => s.id), ['cand-3']);
  assert.equal(describeResolvedTargets(c2, ctx.candidates, ctx.numbers), 'candidate 2');

  // Detour labels resolve to their exact steps in both modes.
  const detour = resolveStepTargets('1a-b', ctx);
  assert.ok(!('problem' in detour));
  assert.deepEqual(detour.steps.map((s) => s.id), ['cand-4', 'cand-5']);

  // Plain step number 2: in standard mode -> step_index 2 (cand-4);
  // in pathway with detours left out (preferPathStep: true) -> main-way pill '2' (cand-6)!
  const standard2 = resolveStepTargets('2', { ...ctx, preferPathStep: false });
  assert.ok(!('problem' in standard2));
  assert.deepEqual(standard2.steps.map((s) => s.id), ['cand-4']);

  const mainWay2 = resolveStepTargets('2', { ...ctx, preferPathStep: true });
  assert.ok(!('problem' in mainWay2));
  assert.deepEqual(mainWay2.steps.map((s) => s.id), ['cand-6']);

  // Mixed list deduplicates overlapping screen + step references in order.
  const mixed = resolveStepTargets('s3, 1b, c2', ctx);
  assert.ok(!('problem' in mixed));
  assert.deepEqual(mixed.steps.map((s) => s.id), ['cand-4', 'cand-5', 'cand-3']);
});

test('reports clear errors for missing screens, candidates, or detour steps', () => {
  const ctx = fixture();
  assert.deepEqual(resolveStepTargets('s9', ctx), { problem: 'there is no Screen 9' });
  assert.deepEqual(resolveStepTargets('c99', ctx), { problem: 'there is no candidate 99' });
  assert.deepEqual(resolveStepTargets('1z', ctx), { problem: 'there is no step 1z' });
  assert.deepEqual(resolveStepTargets('s1', { ...ctx, pathway: undefined }), {
    problem: 'there are no screens in the pathway yet',
  });
  assert.deepEqual(resolveStepTargets('s1', ctx, { single: true, allowScreenInSingle: false }), {
    problem: 'give one step or candidate number, not a screen',
  });
});

test('bulk confirmation prompts guard overwriting scopes without blocking non-overwriting ones', () => {
  const { candidates } = fixture();
  assert.equal(bulkDecisionConfirm('accepted', candidates, 'pending'), null);
  assert.equal(bulkDecisionConfirm('rejected', candidates, 'selected'), null);
  assert.equal(bulkDecisionConfirm('accepted', candidates, 'all'), 'accept 1 rejected step?');
  assert.equal(bulkDecisionConfirm('rejected', candidates, 'all'), 'reject 5 accepted steps?');
});

test('command thumbnail preview includes readable screen/candidate context and caps multi-step strips', () => {
  const ctx = fixture();
  const single = buildStepCommandPreview([ctx.candidates[3]], ctx);
  assert.ok(single);
  assert.equal(single.total, 1);
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].label, 'step 2');
  assert.equal(single.items[0].meta, 'screen 3, candidate 3, 0:04, accepted');
  assert.equal(single.items[0].status, 'accepted');
  assert.ok(single.items[0].imageUrl.includes('frame-4.png'));

  const multi = buildStepCommandPreview(ctx.candidates, { ...ctx, heading: 'all 6 steps', maxItems: 3 });
  assert.ok(multi);
  assert.equal(multi.total, 6);
  assert.equal(multi.items.length, 3);
  assert.equal(multi.heading, 'all 6 steps');
  assert.equal(buildStepCommandPreview([], ctx), null);
});
