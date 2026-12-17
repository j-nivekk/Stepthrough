// Project sharing: pairing codes, invite links, expiry wording, member actions and entry-cell editing.
// Pure functions so they can be tested directly without a browser (tests/sharing.test.ts).

import type { Project, ProjectMember, ProjectRole } from '../types';

/** Characters that may appear in a pairing code (excludes 0, 1, I, L and O so nothing is easily misread). */
export const PAIRING_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const PAIRING_CODE_LENGTH = 8;
export const PAIRING_GROUP_SIZE = 4;

const PAIRING_CHAR_SET = new Set(PAIRING_ALPHABET);
const JOIN_FRAGMENT = '#join=';

export interface InviteExpiryOption {
  hours: number;
  label: string;
  /** Cut short by the end of the account: the server accepts only the standard times and does the cutting. */
  untilAccountEnds?: boolean;
}

export const INVITE_EXPIRY_OPTIONS: readonly InviteExpiryOption[] = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '1 day' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' },
];

export const DEFAULT_INVITE_EXPIRY_HOURS = 168;

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const;

/** Format 8 raw characters as `XXXX-XXXX`; shorter strings stay ungrouped up to 4 chars. */
export function formatPairingCode(raw: string): string {
  const clean = stripPairingChars(raw).slice(0, PAIRING_CODE_LENGTH);
  if (clean.length <= PAIRING_GROUP_SIZE) return clean;
  return `${clean.slice(0, PAIRING_GROUP_SIZE)}-${clean.slice(PAIRING_GROUP_SIZE)}`;
}

/** Uppercase and keep only characters from the pairing-code alphabet. */
export function stripPairingChars(raw: string): string {
  let out = '';
  const upper = raw.toUpperCase();
  for (let index = 0; index < upper.length; index += 1) {
    const ch = upper[index];
    if (PAIRING_CHAR_SET.has(ch)) out += ch;
  }
  return out;
}

/** How a pairing code reads aloud to screen readers: "K 7 Q M, 3 X V D". */
export function spokenPairingCode(code: string): string {
  const clean = stripPairingChars(code).slice(0, PAIRING_CODE_LENGTH);
  const first = clean.slice(0, PAIRING_GROUP_SIZE).split('').join(' ');
  const second = clean.slice(PAIRING_GROUP_SIZE).split('').join(' ');
  return second ? `${first}, ${second}` : first;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Read a complete 8-character pairing code from typed text, a dashed/spaced code, a `#join=` fragment,
 * or a full invite link. Returns formatted `XXXX-XXXX`, or null for anything incomplete or invalid.
 */
export function parsePairingCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  const linkMatch = /(?:^|[#&?])join=([^&#\s]+)/i.exec(trimmed);
  if (linkMatch) {
    candidate = safeDecode(linkMatch[1]).trim();
  }

  // Only whitespace and dashes are ignored as separators; any other character invalidates the code.
  const compacted = candidate.replace(/[\s\-–—\u2010-\u2015]+/g, '').toUpperCase();
  if (compacted.length !== PAIRING_CODE_LENGTH) return null;
  for (let index = 0; index < compacted.length; index += 1) {
    if (!PAIRING_CHAR_SET.has(compacted[index])) return null;
  }
  return `${compacted.slice(0, PAIRING_GROUP_SIZE)}-${compacted.slice(PAIRING_GROUP_SIZE)}`;
}

/** The shareable address for a pairing code: `<origin>/#join=XXXX-XXXX`. */
export function joinLinkAddress(code: string, origin?: string): string {
  const base = (origin ?? window.location.origin).replace(/\/+$/, '');
  const formatted = parsePairingCode(code) ?? formatPairingCode(code);
  return `${base}/${JOIN_FRAGMENT}${formatted}`;
}

/** The raw value after `#join=` in a location hash, or null when the hash is not a join link. */
export function readJoinHashParam(hash: string): string | null {
  const match = /^#join=(.+)$/i.exec(hash.trim());
  if (!match) return null;
  const value = safeDecode(match[1]).trim();
  return value || null;
}

/** Read a valid pairing code from `#join=XXXX-XXXX` in the given hash (or the current location hash). */
export function readJoinCode(hash?: string): string | null {
  const source = hash ?? (typeof window !== 'undefined' ? window.location.hash : '');
  const raw = readJoinHashParam(source);
  return raw ? parsePairingCode(raw) : null;
}

/** Read the raw `#join=` parameter from the current browser address bar. */
export function readCurrentJoinParam(): string | null {
  return typeof window === 'undefined' ? null : readJoinHashParam(window.location.hash);
}

/** Take `#join=...` out of the address bar, so the code is not left in the browser history. */
export function forgetJoinCode(): void {
  if (typeof window === 'undefined') return;
  if (!readJoinHashParam(window.location.hash)) return;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

// ── wording ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Wording for how many other people are in a shared project: `shared with 1 other`, `shared with 2 others`. */
export function formatSharedWith(memberCount: number | null | undefined): string | null {
  if (typeof memberCount !== 'number' || !Number.isFinite(memberCount) || memberCount <= 1) return null;
  const others = Math.floor(memberCount) - 1;
  return others === 1 ? 'shared with 1 other' : `shared with ${others} others`;
}

/**
 * How long a pairing code can work: the standard times, as far as the account of the person making it lasts. The
 * account goes at 00:00 UTC of `deleteAfter`; where that cuts a standard time short, the last choice runs until then.
 */
export function inviteExpiryOptions(
  deleteAfter: string | null | undefined,
  now: Date = new Date(),
): readonly InviteExpiryOption[] {
  if (!deleteAfter) return INVITE_EXPIRY_OPTIONS;
  const end = new Date(`${deleteAfter}T00:00:00Z`);
  if (Number.isNaN(end.getTime()) || end.toISOString().slice(0, 10) !== deleteAfter) return INVITE_EXPIRY_OPTIONS;

  const remaining = end.getTime() - now.getTime();
  const firstTooLong = INVITE_EXPIRY_OPTIONS.findIndex((option) => option.hours * 3_600_000 > remaining);
  if (firstTooLong === -1) return INVITE_EXPIRY_OPTIONS;

  const year = end.getUTCFullYear() !== now.getUTCFullYear() ? ` ${end.getUTCFullYear()}` : '';
  return [
    ...INVITE_EXPIRY_OPTIONS.slice(0, firstTooLong),
    {
      hours: INVITE_EXPIRY_OPTIONS[firstTooLong].hours,
      label: `until your account ends, ${end.getUTCDate()} ${MONTHS[end.getUTCMonth()]}${year}`,
      untilAccountEnds: true,
    },
  ];
}

/** The chosen time, or the longest there is when the account ends before it. */
export function inviteExpiryChoice(options: readonly InviteExpiryOption[], hours: number): InviteExpiryOption {
  return options.find((option) => option.hours === hours) ?? options[options.length - 1];
}

/** The chosen time in words: `works for 7 days`, `works until your account ends, 20 december`. */
export function formatExpiryChoice(choice: InviteExpiryOption): string {
  return choice.untilAccountEnds ? `works ${choice.label}` : `works for ${choice.label}`;
}

/** When an open invite stops working: `works until 24 december, 14:05` (with year when it differs from `now`). */
export function formatInviteExpiry(expiresAt: string, now: Date = new Date()): string {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return `works until ${expiresAt}`;
  const day = date.getDate();
  const month = MONTHS[date.getMonth()];
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const year = date.getFullYear() !== now.getFullYear() ? ` ${date.getFullYear()}` : '';
  return `works until ${day} ${month}${year}, ${hours}:${minutes}`;
}

/** Display text for a member in the share window (`everyone tagged <tag>` for tag entries). */
export function memberDisplayName(member: Pick<ProjectMember, 'kind' | 'name'>): string {
  if (member.kind === 'tag') {
    const tag = member.name.replace(/^tag:/, '');
    return `everyone tagged ${tag}`;
  }
  return member.name;
}

// ── visibility & permissions ─────────────────────────────────────────────────────────────────────────────────────────

/** Whether the share window is offered for a project (it can be shared, or more than one person is already in it). */
export function canOpenSharing(project: Pick<Project, 'can_share' | 'member_count'>): boolean {
  return project.can_share || project.member_count > 1;
}

/** Only an owner may delete a project. */
export function canDeleteProject(project: Pick<Project, 'role'>): boolean {
  return project.role === 'owner';
}

export type MemberActionKind = 'make_owner' | 'make_editor' | 'remove';

export interface MemberActionOption {
  kind: MemberActionKind;
  label: string;
  danger?: boolean;
  divider?: boolean;
}

function accountOwnerCount(members: readonly ProjectMember[]): number {
  return members.filter((member) => member.kind === 'account' && member.role === 'owner').length;
}

/**
 * Actions shown in a member's row menu in the share window.
 * Only owners see menus; tag entries have no menu; the last owner cannot become an editor or be removed;
 * leaving oneself happens via the bottom "leave project" button rather than "remove".
 */
export function memberRowActions(
  viewerRole: ProjectRole,
  members: readonly ProjectMember[],
  target: ProjectMember,
): MemberActionOption[] {
  if (viewerRole !== 'owner' || target.kind !== 'account') return [];
  const owners = accountOwnerCount(members);

  if (target.is_you) {
    if (target.role === 'owner' && owners > 1) {
      return [{ kind: 'make_editor', label: 'make editor' }];
    }
    return [];
  }

  const actions: MemberActionOption[] = [];
  if (target.role === 'owner') {
    if (owners > 1) {
      actions.push({ kind: 'make_editor', label: 'make editor' });
      actions.push({ kind: 'remove', label: 'remove', danger: true, divider: true });
    }
    return actions;
  }

  actions.push({ kind: 'make_owner', label: 'make owner' });
  if (target.role === 'viewer') {
    actions.push({ kind: 'make_editor', label: 'make editor' });
  }
  actions.push({ kind: 'remove', label: 'remove', danger: true, divider: true });
  return actions;
}

export interface LeaveProjectStatus {
  visible: boolean;
  allowed: boolean;
  reason: string | null;
}

/** Whether the logged-in account can leave the project, and why not when it is the last owner. */
export function leaveProjectStatus(members: readonly ProjectMember[]): LeaveProjectStatus {
  const self = members.find((member) => member.is_you && member.kind === 'account');
  if (!self) return { visible: false, allowed: false, reason: null };
  if (self.role === 'owner' && accountOwnerCount(members) <= 1) {
    const hasOthers = members.some((member) => !member.is_you && member.kind === 'account');
    return {
      visible: true,
      allowed: false,
      reason: hasOthers ? 'make someone else an owner first' : 'you are the only owner',
    };
  }
  return { visible: true, allowed: true, reason: null };
}

// ── pairing-code cell editing (pure state transitions) ───────────────────────────────────────────────────────────────

export interface PairingCellState {
  /** 0 to 8 uppercase characters from PAIRING_ALPHABET (no dash). */
  value: string;
  /** Caret position, 0..value.length (the active cell is min(cursor, 7)). */
  cursor: number;
}

export interface PairingSelection {
  start: number;
  end: number;
}

export const EMPTY_PAIRING_CELLS: PairingCellState = { value: '', cursor: 0 };

function clampIndex(index: number, max: number): number {
  return Math.max(0, Math.min(max, index));
}

function normalizedSelection(state: PairingCellState, selection?: PairingSelection): PairingSelection {
  const len = state.value.length;
  if (!selection) {
    const pos = clampIndex(state.cursor, len);
    return { start: pos, end: pos };
  }
  const start = clampIndex(Math.min(selection.start, selection.end), len);
  const end = clampIndex(Math.max(selection.start, selection.end), len);
  return { start, end };
}

/**
 * Type or insert text at the cursor/selection. Lower case becomes upper case, characters outside
 * PAIRING_ALPHABET are refused quietly, and typing on an occupied cell overwrites it and advances.
 */
export function typeIntoPairingCells(
  state: PairingCellState,
  text: string,
  selection?: PairingSelection,
): PairingCellState {
  const chars = stripPairingChars(text);
  if (!chars) return state;

  const { start, end } = normalizedSelection(state, selection);
  const tailStart = end > start ? end : start + chars.length;
  const nextValue = (state.value.slice(0, start) + chars + state.value.slice(tailStart)).slice(0, PAIRING_CODE_LENGTH);
  const nextCursor = Math.min(PAIRING_CODE_LENGTH, start + chars.length, nextValue.length);
  return { value: nextValue, cursor: nextCursor };
}

/**
 * Paste into any cell. A full valid code or `#join=` link replaces all 8 cells; a URL without a valid
 * code is refused quietly; a shorter code fragment inserts/overwrites from the cursor.
 */
export function pasteIntoPairingCells(
  state: PairingCellState,
  pasted: string,
  selection?: PairingSelection,
): PairingCellState {
  const full = parsePairingCode(pasted);
  if (full) {
    const raw = stripPairingChars(full);
    return { value: raw, cursor: raw.length };
  }
  const trimmed = pasted.trim();
  // Never salvage letters out of an unrelated URL such as "https://example.com" -> "HTTPSEXA".
  if (/^https?:\/\//i.test(trimmed) || /(?:^|[#&?])join=/i.test(trimmed)) {
    return state;
  }
  return typeIntoPairingCells(state, pasted, selection);
}

/** Backspace deletes the selected range, or the character before the cursor and moves back. */
export function backspacePairingCells(
  state: PairingCellState,
  selection?: PairingSelection,
): PairingCellState {
  const { start, end } = normalizedSelection(state, selection);
  if (end > start) {
    return {
      value: state.value.slice(0, start) + state.value.slice(end),
      cursor: start,
    };
  }
  if (start === 0) return state;
  return {
    value: state.value.slice(0, start - 1) + state.value.slice(start),
    cursor: start - 1,
  };
}

/** Forward Delete removes the selected range, or the character at the cursor. */
export function deletePairingCells(
  state: PairingCellState,
  selection?: PairingSelection,
): PairingCellState {
  const { start, end } = normalizedSelection(state, selection);
  if (end > start) {
    return {
      value: state.value.slice(0, start) + state.value.slice(end),
      cursor: start,
    };
  }
  if (start >= state.value.length) return state;
  return {
    value: state.value.slice(0, start) + state.value.slice(start + 1),
    cursor: start,
  };
}

/** Move the cursor with arrow / Home / End keys, staying within the entered characters. */
export function movePairingCursor(
  state: PairingCellState,
  direction: 'left' | 'right' | 'home' | 'end',
): PairingCellState {
  const max = state.value.length;
  switch (direction) {
    case 'left':
      return { value: state.value, cursor: Math.max(0, state.cursor - 1) };
    case 'right':
      return { value: state.value, cursor: Math.min(max, state.cursor + 1) };
    case 'home':
      return { value: state.value, cursor: 0 };
    case 'end':
      return { value: state.value, cursor: max };
  }
}

/**
 * Reconcile a native `<input>` change event (including mobile keyboards and autofill) with the
 * previous cell state so typing, deletion, invalid characters and pasted links all behave consistently.
 */
export function reconcilePairingInput(
  prev: PairingCellState,
  nextRaw: string,
  nextSelectionStart: number | null,
): PairingCellState {
  const full = parsePairingCode(nextRaw);
  if (full) {
    const raw = stripPairingChars(full);
    return { value: raw, cursor: raw.length };
  }

  const trimmed = nextRaw.trim();
  if (/^https?:\/\//i.test(trimmed) || /(?:^|[#&?])join=/i.test(trimmed)) {
    return prev;
  }

  const caret = nextSelectionStart ?? nextRaw.length;
  const delta = nextRaw.length - prev.value.length;

  // Single or multi-character insertion (e.g. mobile keyboard typing at the cursor): overwrite-advance
  // on occupied cells and refuse invalid characters quietly.
  if (delta > 0 && caret >= delta) {
    const insertStart = caret - delta;
    const before = nextRaw.slice(0, insertStart);
    const after = nextRaw.slice(caret);
    if (before + after === prev.value) {
      const inserted = nextRaw.slice(insertStart, caret);
      return typeIntoPairingCells({ value: prev.value, cursor: insertStart }, inserted);
    }
  }

  // Deletion or replacement (e.g. mobile Backspace or replacing a selection).
  const cleanedBeforeCaret = stripPairingChars(nextRaw.slice(0, caret));
  const cleaned = stripPairingChars(nextRaw).slice(0, PAIRING_CODE_LENGTH);
  return {
    value: cleaned,
    cursor: Math.min(cleaned.length, cleanedBeforeCaret.length),
  };
}
