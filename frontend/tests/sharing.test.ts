import assert from 'node:assert/strict';
import test from 'node:test';

import { barState, parseLine } from '../src/lib/commands';
import { formatProjectSummary } from '../src/lib/formatters';
import {
  DEFAULT_INVITE_EXPIRY_HOURS,
  EMPTY_PAIRING_CELLS,
  INVITE_EXPIRY_OPTIONS,
  PAIRING_ALPHABET,
  backspacePairingCells,
  canDeleteProject,
  canOpenSharing,
  deletePairingCells,
  formatExpiryChoice,
  formatInviteExpiry,
  formatPairingCode,
  formatSharedWith,
  inviteExpiryChoice,
  inviteExpiryOptions,
  joinLinkAddress,
  leaveProjectStatus,
  memberDisplayName,
  memberRowActions,
  movePairingCursor,
  parsePairingCode,
  pasteIntoPairingCells,
  readJoinCode,
  readJoinHashParam,
  reconcilePairingInput,
  spokenPairingCode,
  typeIntoPairingCells,
} from '../src/lib/sharing';
import type { Project, ProjectMember } from '../src/types';

function makeMember(overrides: Partial<ProjectMember> & Pick<ProjectMember, 'id' | 'name' | 'role'>): ProjectMember {
  return {
    kind: 'account',
    is_you: false,
    joined_at: '2026-12-17T10:00:00Z',
    ...overrides,
  };
}

test('reading pairing codes: case, dashes, spaces, pasted links and nonsense', () => {
  assert.equal(parsePairingCode('K7QM-3XVD'), 'K7QM-3XVD');
  assert.equal(parsePairingCode('k7qm-3xvd'), 'K7QM-3XVD');
  assert.equal(parsePairingCode('k7qm3xvd'), 'K7QM-3XVD');
  assert.equal(parsePairingCode('  k7qm 3xvd  '), 'K7QM-3XVD');
  assert.equal(parsePairingCode('k7qm – 3xvd'), 'K7QM-3XVD');
  assert.equal(parsePairingCode('K 7 Q M - 3 X V D'), 'K7QM-3XVD');

  // Pasted links and fragments
  assert.equal(parsePairingCode('https://stepthrough.example.org/#join=K7QM-3XVD'), 'K7QM-3XVD');
  assert.equal(parsePairingCode('http://localhost:5173/#join=k7qm3xvd'), 'K7QM-3XVD');
  assert.equal(parsePairingCode('https://example.org/app/#join=k7qm%203xvd'), 'K7QM-3XVD');
  assert.equal(parsePairingCode('#join=K7QM-3XVD'), 'K7QM-3XVD');
  assert.equal(parsePairingCode('join=k7qm-3xvd'), 'K7QM-3XVD');

  // Nonsense, wrong lengths and easily misread characters (0, 1, I, L, O)
  assert.equal(parsePairingCode(''), null);
  assert.equal(parsePairingCode('   '), null);
  assert.equal(parsePairingCode('K7QM-3XV'), null);
  assert.equal(parsePairingCode('K7QM-3XVD9'), null);
  assert.equal(parsePairingCode('K7QM-3XVO'), null);
  assert.equal(parsePairingCode('K7QM-3XVI'), null);
  assert.equal(parsePairingCode('K7QM-3XVL'), null);
  assert.equal(parsePairingCode('K7QM-3XV0'), null);
  assert.equal(parsePairingCode('K7QM-3XV1'), null);
  assert.equal(parsePairingCode('hello world'), null);
  assert.equal(parsePairingCode('https://stepthrough.example.org/projects'), null);
  assert.equal(parsePairingCode('https://stepthrough.example.org/#link=abcdef123456'), null);

  // Every character in PAIRING_ALPHABET is accepted
  assert.equal(PAIRING_ALPHABET.length, 31);
  assert.equal(parsePairingCode(PAIRING_ALPHABET.slice(0, 8)), '2345-6789');
  assert.equal(formatPairingCode('k7qm3xvd'), 'K7QM-3XVD');
  assert.equal(spokenPairingCode('K7QM-3XVD'), 'K 7 Q M, 3 X V D');
});

test('join link address and #join= hash reading keep the code intact', () => {
  assert.equal(joinLinkAddress('K7QM-3XVD', 'https://stepthrough.example.org'), 'https://stepthrough.example.org/#join=K7QM-3XVD');
  assert.equal(joinLinkAddress('k7qm3xvd', 'https://stepthrough.example.org/'), 'https://stepthrough.example.org/#join=K7QM-3XVD');

  // Hash survival: reading from #join= returns the normalised code and does not touch other hashes
  const link = new URL(joinLinkAddress('K7QM-3XVD', 'https://stepthrough.example.org'));
  assert.equal(link.hash, '#join=K7QM-3XVD');
  assert.equal(readJoinHashParam(link.hash), 'K7QM-3XVD');
  assert.equal(readJoinCode(link.hash), 'K7QM-3XVD');
  assert.equal(readJoinCode('#join=k7qm3xvd'), 'K7QM-3XVD');
  assert.equal(readJoinCode('#join=k7qm%2D3xvd'), 'K7QM-3XVD');

  // Malformed #join= still registers a hash param (so the join screen can report an error) while readJoinCode is null
  assert.equal(readJoinHashParam('#join=BAD'), 'BAD');
  assert.equal(readJoinCode('#join=BAD'), null);

  // Non-join hashes are ignored
  assert.equal(readJoinHashParam(''), null);
  assert.equal(readJoinHashParam('#join='), null);
  assert.equal(readJoinHashParam('#link=some-token'), null);
  assert.equal(readJoinCode('#link=some-token'), null);
});

test('wording for members, project summary, expiry choices and expiry timestamps', () => {
  assert.equal(formatSharedWith(0), null);
  assert.equal(formatSharedWith(1), null);
  assert.equal(formatSharedWith(2), 'shared with 1 other');
  assert.equal(formatSharedWith(3), 'shared with 2 others');

  assert.equal(memberDisplayName(makeMember({ id: 'u1', name: 'Ada', role: 'owner' })), 'Ada');
  assert.equal(memberDisplayName({ kind: 'tag', name: 'students' }), 'everyone tagged students');
  assert.equal(memberDisplayName({ kind: 'tag', name: 'tag:students' }), 'everyone tagged students');

  assert.deepEqual(INVITE_EXPIRY_OPTIONS.map(formatExpiryChoice), [
    'works for 1 hour', 'works for 1 day', 'works for 7 days', 'works for 30 days',
  ]);

  const now = new Date(2026, 11, 17, 17, 0, 0);
  const sameYear = new Date(2026, 11, 24, 14, 5, 0).toISOString();
  assert.equal(formatInviteExpiry(sameYear, now), 'works until 24 december, 14:05');

  const nextYear = new Date(2027, 0, 8, 9, 3, 0).toISOString();
  assert.equal(formatInviteExpiry(nextYear, now), 'works until 8 january 2027, 09:03');

  const baseProject: Project = {
    id: 'p1',
    name: 'Checkout',
    slug: 'checkout',
    created_at: '2026-12-17T10:00:00Z',
    recording_count: 2,
    run_count: 3,
    last_activity_at: '2026-12-17T10:00:00Z',
    modified_at: '2026-12-17T10:00:00Z',
    modified_by_name: 'Ada',
    role: 'owner',
    member_count: 1,
    can_share: true,
  };
  assert.ok(!formatProjectSummary(baseProject).includes('shared with'));
  assert.ok(formatProjectSummary({ ...baseProject, member_count: 3 }).includes('shared with 2 others'));
});

test('permissions and actions shown per role, last-owner protection and tag entries', () => {
  // Entry points
  assert.equal(canOpenSharing({ can_share: true, member_count: 1 }), true);
  assert.equal(canOpenSharing({ can_share: false, member_count: 2 }), true);
  assert.equal(canOpenSharing({ can_share: false, member_count: 1 }), false);
  assert.equal(canDeleteProject({ role: 'owner' }), true);
  assert.equal(canDeleteProject({ role: 'editor' }), false);
  assert.equal(canDeleteProject({ role: 'viewer' }), false);

  const soleOwner = makeMember({ id: 'u1', name: 'Ada', role: 'owner', is_you: true });
  const editor = makeMember({ id: 'u2', name: 'Grace', role: 'editor' });
  const viewer = makeMember({ id: 'u3', name: 'Linus', role: 'viewer' });
  const tagEntry = makeMember({ id: 'tag:class', kind: 'tag', name: 'class', role: 'editor' });

  // Sole owner with an editor, viewer and tag entry
  const membersOneOwner = [soleOwner, editor, viewer, tagEntry];
  assert.deepEqual(memberRowActions('owner', membersOneOwner, soleOwner), []);
  assert.deepEqual(
    memberRowActions('owner', membersOneOwner, editor).map((a) => a.kind),
    ['make_owner', 'remove'],
  );
  assert.deepEqual(
    memberRowActions('owner', membersOneOwner, viewer).map((a) => a.kind),
    ['make_owner', 'make_editor', 'remove'],
  );
  assert.deepEqual(memberRowActions('owner', membersOneOwner, tagEntry), []);

  // Sole owner cannot leave, and sees why
  assert.deepEqual(leaveProjectStatus([soleOwner]), {
    visible: true,
    allowed: false,
    reason: 'you are the only owner',
  });
  assert.deepEqual(leaveProjectStatus(membersOneOwner), {
    visible: true,
    allowed: false,
    reason: 'make someone else an owner first',
  });

  // Two owners: each can become editor, other owner can be removed, self can leave
  const secondOwner = makeMember({ id: 'u4', name: 'Babbage', role: 'owner' });
  const membersTwoOwners = [soleOwner, secondOwner, editor];
  assert.deepEqual(
    memberRowActions('owner', membersTwoOwners, soleOwner).map((a) => a.kind),
    ['make_editor'],
  );
  assert.deepEqual(
    memberRowActions('owner', membersTwoOwners, secondOwner).map((a) => a.kind),
    ['make_editor', 'remove'],
  );
  assert.deepEqual(leaveProjectStatus(membersTwoOwners), {
    visible: true,
    allowed: true,
    reason: null,
  });

  // Editors see no member row menus at all, and can always leave
  const editorSelf = makeMember({ id: 'u2', name: 'Grace', role: 'editor', is_you: true });
  const otherOwner = makeMember({ id: 'u1', name: 'Ada', role: 'owner' });
  const editorView = [otherOwner, editorSelf];
  assert.deepEqual(memberRowActions('editor', editorView, otherOwner), []);
  assert.deepEqual(memberRowActions('editor', editorView, editorSelf), []);
  assert.deepEqual(leaveProjectStatus(editorView), {
    visible: true,
    allowed: true,
    reason: null,
  });
});

test('pairing cells: typing, invalid characters, arrow keys, overwriting, pasting and backspace', () => {
  // Typing lower case uppercases and moves on
  let state = EMPTY_PAIRING_CELLS;
  state = typeIntoPairingCells(state, 'k');
  assert.deepEqual(state, { value: 'K', cursor: 1 });
  state = typeIntoPairingCells(state, '7');
  assert.deepEqual(state, { value: 'K7', cursor: 2 });

  // Characters never in a code (0, 1, I, L, O, punctuation) are refused quietly
  assert.deepEqual(typeIntoPairingCells(state, 'o'), state);
  assert.deepEqual(typeIntoPairingCells(state, '1'), state);
  assert.deepEqual(typeIntoPairingCells(state, 'i'), state);
  assert.deepEqual(typeIntoPairingCells(state, 'l'), state);
  assert.deepEqual(typeIntoPairingCells(state, '0'), state);
  assert.deepEqual(typeIntoPairingCells(state, '-'), state);

  // Backspace moves back and deletes the previous character
  state = typeIntoPairingCells(state, 'qm');
  assert.deepEqual(state, { value: 'K7QM', cursor: 4 });
  state = backspacePairingCells(state);
  assert.deepEqual(state, { value: 'K7Q', cursor: 3 });

  // Arrow keys move inside entered characters; typing on an occupied cell overwrites it
  state = movePairingCursor(state, 'left');
  state = movePairingCursor(state, 'left');
  assert.deepEqual(state, { value: 'K7Q', cursor: 1 });
  state = typeIntoPairingCells(state, '8');
  assert.deepEqual(state, { value: 'K8Q', cursor: 2 });

  // Forward delete removes the character at the cursor
  state = deletePairingCells(state);
  assert.deepEqual(state, { value: 'K8', cursor: 2 });

  // Home / End and bounds
  assert.deepEqual(movePairingCursor(state, 'home'), { value: 'K8', cursor: 0 });
  assert.deepEqual(movePairingCursor({ value: 'K8', cursor: 0 }, 'left'), { value: 'K8', cursor: 0 });
  assert.deepEqual(movePairingCursor(state, 'end'), { value: 'K8', cursor: 2 });
  assert.deepEqual(movePairingCursor(state, 'right'), { value: 'K8', cursor: 2 });
  assert.deepEqual(backspacePairingCells({ value: 'K8', cursor: 0 }), { value: 'K8', cursor: 0 });

  // Pasting a full code or full link into any cell fills all 8 cells
  assert.deepEqual(pasteIntoPairingCells({ value: 'K8', cursor: 1 }, 'k7qm-3xvd'), {
    value: 'K7QM3XVD',
    cursor: 8,
  });
  assert.deepEqual(
    pasteIntoPairingCells({ value: 'K8', cursor: 1 }, 'https://stepthrough.example.org/#join=k7qm-3xvd'),
    { value: 'K7QM3XVD', cursor: 8 },
  );

  // Pasting an unrelated URL is refused quietly (does not extract "HTTPSEXA")
  assert.deepEqual(
    pasteIntoPairingCells({ value: 'K8', cursor: 2 }, 'https://example.org/projects'),
    { value: 'K8', cursor: 2 },
  );

  // Pasting a partial code inserts at the cursor
  assert.deepEqual(pasteIntoPairingCells({ value: 'K7QM', cursor: 4 }, '3x-vd'), {
    value: 'K7QM3XVD',
    cursor: 8,
  });

  // Selection replacement and backspace over selection
  assert.deepEqual(backspacePairingCells({ value: 'K7QM', cursor: 3 }, { start: 1, end: 3 }), {
    value: 'KM',
    cursor: 1,
  });
  assert.deepEqual(typeIntoPairingCells({ value: 'K7QM', cursor: 3 }, 'a', { start: 1, end: 3 }), {
    value: 'KAM',
    cursor: 2,
  });

  // Mobile/native input reconciliation handles typing, invalid chars, deletion and autofill
  assert.deepEqual(reconcilePairingInput({ value: 'K7Q', cursor: 3 }, 'K7Qm', 4), { value: 'K7QM', cursor: 4 });
  assert.deepEqual(reconcilePairingInput({ value: 'K7Q', cursor: 3 }, 'K7Qo', 4), { value: 'K7Q', cursor: 3 });
  assert.deepEqual(reconcilePairingInput({ value: 'K7QM', cursor: 4 }, 'K7Q', 3), { value: 'K7Q', cursor: 3 });
  assert.deepEqual(
    reconcilePairingInput({ value: '', cursor: 0 }, 'https://server.test/#join=K7QM-3XVD', 35),
    { value: 'K7QM3XVD', cursor: 8 },
  );
});

test('share and join commands parse and integrate with the command grammar', () => {
  assert.equal(parseLine('/share').spec?.id, 'shareproject');
  assert.equal(parseLine('/share ').spec?.id, 'shareproject');
  assert.equal(parseLine('/share project').spec?.id, 'shareproject');
  assert.equal(parseLine('/share project Checkout').spec?.id, 'shareproject');
  assert.equal(parseLine('/share project Checkout').arg, 'Checkout');
  assert.equal(parseLine('/share Checkout').spec?.id, 'shareproject');
  assert.equal(parseLine('/share Checkout').arg, 'Checkout');

  assert.equal(parseLine('/join').spec?.id, 'joinproject');
  assert.equal(parseLine('/join').arg, '');
  assert.equal(parseLine('/join K7QM-3XVD').spec?.id, 'joinproject');
  assert.equal(parseLine('/join K7QM-3XVD').arg, 'K7QM-3XVD');
  assert.equal(parseLine('/join P7QM-3XVD').spec?.id, 'joinproject');
  assert.equal(parseLine('/join P7QM-3XVD').arg, 'P7QM-3XVD');
  assert.equal(parseLine('/join project K7QM-3XVD').spec?.id, 'joinproject');
  assert.equal(parseLine('/join project K7QM-3XVD').arg, 'K7QM-3XVD');

  const run = () => undefined;
  const lookup = (key: string) =>
    key === 'shareproject'
      ? { run, choices: () => [{ value: 'Checkout', note: 'shared with 2 others' }] }
      : key === 'joinproject'
        ? { run }
        : undefined;
  assert.equal(barState('/share Checkout', lookup).ready, true);
  assert.equal(barState('/join K7QM-3XVD', lookup).ready, true);
  assert.equal(barState('/join', lookup).ready, true);
});

test('all four times are offered without a readable end date or with at least 30 days left', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  for (const end of [null, undefined, '', 'unknown', '2026-11-31', '2026-12-31', '2027-01-01']) {
    const options = inviteExpiryOptions(end, now);
    assert.deepEqual(options, [
      { hours: 1, label: '1 hour' },
      { hours: 24, label: '1 day' },
      { hours: 168, label: '7 days' },
      { hours: 720, label: '30 days' },
    ]);
    assert.equal(formatExpiryChoice(inviteExpiryChoice(options, DEFAULT_INVITE_EXPIRY_HOURS)), 'works for 7 days');
  }
});

test('the last choice sends the shortest duration that runs past the account end', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const threeDays = inviteExpiryOptions('2026-12-04', now);
  assert.deepEqual(threeDays, [
    { hours: 1, label: '1 hour' },
    { hours: 24, label: '1 day' },
    { hours: 168, label: 'until your account ends, 4 december', untilAccountEnds: true },
  ]);
  assert.equal(inviteExpiryChoice(threeDays, DEFAULT_INVITE_EXPIRY_HOURS), threeDays[2]);
  assert.equal(inviteExpiryChoice(threeDays, 720), threeDays[2]);
  assert.equal(inviteExpiryChoice(threeDays, 24), threeDays[1]);

  const twentyDays = inviteExpiryOptions('2026-12-21', now);
  assert.deepEqual(twentyDays, [
    { hours: 1, label: '1 hour' },
    { hours: 24, label: '1 day' },
    { hours: 168, label: '7 days' },
    { hours: 720, label: 'until your account ends, 21 december', untilAccountEnds: true },
  ]);
  assert.equal(inviteExpiryChoice(twentyDays, DEFAULT_INVITE_EXPIRY_HOURS), twentyDays[2]);
  assert.equal(inviteExpiryChoice(twentyDays, 720), twentyDays[3]);
});

test('seven days fits up to and including midnight UTC', () => {
  for (const time of ['2026-12-12T23:59:59.999Z', '2026-12-13T00:00:00Z']) {
    const options = inviteExpiryOptions('2026-12-20', new Date(time));
    assert.equal(formatExpiryChoice(inviteExpiryChoice(options, DEFAULT_INVITE_EXPIRY_HOURS)), 'works for 7 days');
    assert.equal(options[3].hours, 720);
  }
  const options = inviteExpiryOptions('2026-12-20', new Date('2026-12-13T00:00:00.001Z'));
  assert.equal(options.length, 3);
  assert.equal(inviteExpiryChoice(options, 168).hours, 168);
  assert.equal(formatExpiryChoice(inviteExpiryChoice(options, DEFAULT_INVITE_EXPIRY_HOURS)), 'works until your account ends, 20 december');
});

test('with less than an hour left or after the account ends there is just one choice', () => {
  for (const time of ['2026-12-19T23:50:00Z', '2026-12-20T00:00:00Z', '2026-12-21T00:00:00Z']) {
    const options = inviteExpiryOptions('2026-12-20', new Date(time));
    assert.deepEqual(options, [{ hours: 1, label: 'until your account ends, 20 december', untilAccountEnds: true }]);
    assert.equal(inviteExpiryChoice(options, 24), options[0]);
  }
});

test('the account date keeps its day and year west of UTC', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/Los_Angeles';
    const now = new Date('2026-12-19T08:00:00-08:00');
    const tomorrow = inviteExpiryOptions('2026-12-20', now);
    assert.deepEqual(tomorrow.map((option) => option.hours), [1, 24]);
    assert.equal(tomorrow[1].label, 'until your account ends, 20 december');
    const nextYear = inviteExpiryOptions('2027-01-01', now);
    assert.equal(formatExpiryChoice(nextYear[3]), 'works until your account ends, 1 january 2027');
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
