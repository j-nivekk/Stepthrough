import assert from 'node:assert/strict';
import test from 'node:test';

import { formatProjectContents, formatProjectSummary } from '../src/lib/formatters';
import { describeSharing } from '../src/lib/sharedMark';
import type { Project, ProjectRole } from '../src/types';

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'Winter school, group 2',
    slug: 'winter-school-group-2',
    created_at: '2026-12-17T10:00:00Z',
    recording_count: 1,
    run_count: 2,
    last_activity_at: '2026-12-17T10:00:00Z',
    modified_at: '2026-12-17T10:00:00Z',
    modified_by_name: 'Anna',
    role: 'owner',
    member_count: 1,
    can_share: true,
    ...overrides,
  };
}

test('describeSharing wording for every role and member count', () => {
  const roles: ProjectRole[] = ['owner', 'editor', 'viewer'];
  for (const role of roles) {
    assert.equal(describeSharing({ role, member_count: 0 }), null);
    assert.equal(describeSharing({ role, member_count: 1 }), null);
    assert.equal(describeSharing({ role, member_count: -1 }), null);
    assert.equal(describeSharing({ role, member_count: Number.NaN }), null);
  }

  assert.equal(describeSharing({ role: 'owner', member_count: 2 }), 'shared with 1 other');
  assert.equal(describeSharing({ role: 'owner', member_count: 3 }), 'shared with 2 others');
  assert.equal(describeSharing({ role: 'owner', member_count: 4 }), 'shared with 3 others');

  assert.equal(describeSharing({ role: 'editor', member_count: 2 }), 'shared with you');
  assert.equal(describeSharing({ role: 'editor', member_count: 3 }), 'shared with you and 1 other');
  assert.equal(describeSharing({ role: 'editor', member_count: 4 }), 'shared with you and 2 others');

  assert.equal(describeSharing({ role: 'viewer', member_count: 2 }), 'shared with you');
  assert.equal(describeSharing({ role: 'viewer', member_count: 3 }), 'shared with you and 1 other');
  assert.equal(describeSharing({ role: 'viewer', member_count: 5 }), 'shared with you and 3 others');
});

test('formatProjectContents gives only the video and run counts', () => {
  assert.equal(formatProjectContents(makeProject({ member_count: 4 })), '1 video and 2 runs');
  assert.equal(formatProjectContents(makeProject({ recording_count: 2, run_count: 1 })), '2 videos and 1 run');
});

test('formatProjectSummary reflects own shared, joined and unshared projects', () => {
  const unshared = formatProjectSummary(makeProject({ role: 'owner', member_count: 1 }));
  assert.ok(!unshared.includes('shared with'));

  const ownOneOther = formatProjectSummary(makeProject({ role: 'owner', member_count: 2 }));
  assert.ok(ownOneOther.includes('1 video and 2 runs, shared with 1 other, '));

  const ownManyOthers = formatProjectSummary(makeProject({ role: 'owner', member_count: 4 }));
  assert.ok(ownManyOthers.includes('1 video and 2 runs, shared with 3 others, '));

  const joinedPair = formatProjectSummary(makeProject({ role: 'editor', member_count: 2 }));
  assert.ok(joinedPair.includes('1 video and 2 runs, shared with you, '));

  const joinedOneOther = formatProjectSummary(makeProject({ role: 'editor', member_count: 3 }));
  assert.ok(joinedOneOther.includes('1 video and 2 runs, shared with you and 1 other, '));

  const joinedViewer = formatProjectSummary(makeProject({ role: 'viewer', member_count: 4 }));
  assert.ok(joinedViewer.includes('1 video and 2 runs, shared with you and 2 others, '));
});
