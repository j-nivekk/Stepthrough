import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { AccountPanel } from '../src/features/account/AccountPanel';
import { describeStatus } from '../src/features/account/ExternalAccountsSettings';
import { LoginScreen } from '../src/features/account/LoginScreen';
import { UserRow, describeUser } from '../src/features/account/UserRow';
import { externalLabel, externalTagProblem, isExternal } from '../src/lib/externalAccounts';
import type { AdminUser, ExternalAccountsInfo, ExternalAccountsStatus, SessionUser } from '../src/types';

const FOURCAT: ExternalAccountsInfo = { label: '4CAT', website: 'https://4cat.example.org', paused: false };
const NOW = Date.parse('2026-12-07T12:00:00Z');

function person(changes: Partial<AdminUser> = {}): AdminUser {
  return {
    id: 'anna',
    name: 'anna@example.org',
    display_name: null,
    tags: ['course'],
    is_admin: false,
    delete_after: null,
    is_builtin: false,
    is_disabled: false,
    has_password: false,
    open_link: null,
    notes: null,
    project_count: 2,
    created_at: '2026-12-01T10:00:00Z',
    last_seen_at: null,
    ...changes,
  };
}

const noop = () => undefined;

test('the other system is named in lower case, and its accounts are told apart', () => {
  assert.equal(externalLabel(FOURCAT), '4cat');
  assert.equal(externalLabel(null), 'the other system');
  assert.equal(isExternal({ password_source: 'external' }), true);
  assert.equal(isExternal({ password_source: 'local' }), false);
  assert.equal(isExternal({}), false); // a server without external accounts says nothing
});

test('an account with the other system\'s password is never an administrator, shared or a visitor', () => {
  assert.equal(externalTagProblem(['course', 'block-2'], '4cat'), null);
  assert.match(externalTagProblem(['admin'], '4cat') ?? '', /4cat password cannot be admin/);
  assert.match(externalTagProblem(['shared', 'visitor'], '4cat') ?? '', /shared or visitor/);
});

test('the login page mentions the other system only where it may sign in', () => {
  const plain = renderToStaticMarkup(createElement(LoginScreen, { onLoggedIn: noop }));
  assert.doesNotMatch(plain, /4cat/);
  assert.match(plain, /forgot your password\? ask an administrator for a new link\./);

  const on = renderToStaticMarkup(createElement(LoginScreen, { onLoggedIn: noop, external: FOURCAT }));
  assert.match(on, /you can also sign in with your 4cat name and password\./);
  assert.match(on, /reset it in <a href="https:\/\/4cat\.example\.org"[^>]*>4cat<\/a>/);

  const paused = renderToStaticMarkup(createElement(LoginScreen, { onLoggedIn: noop, external: { ...FOURCAT, paused: true } }));
  assert.match(paused, /signing in with 4cat accounts is paused for now/);
  assert.doesNotMatch(paused, /you can also sign in/);
});

test('an account with the other system\'s password changes it there, not here', () => {
  const user: SessionUser = { ...person(), password_source: 'external' };
  const props = { isLoggingOut: false, open: true, onClose: noop, onLogOut: noop, onOpenUsers: noop };
  const external = renderToStaticMarkup(createElement(AccountPanel, { ...props, user, external: FOURCAT }));
  assert.match(external, /you change your password in <a href="https:\/\/4cat\.example\.org"/);
  assert.doesNotMatch(external, /current password/);

  const local = renderToStaticMarkup(createElement(AccountPanel, { ...props, user: person() }));
  assert.match(local, /current password/);
  assert.doesNotMatch(local, /4cat/);
});

test('administrators see where each password lives, and get no link for the other system\'s', () => {
  const anna = person({ password_source: 'external', last_seen_at: '2026-12-07T11:00:00Z' });
  assert.match(describeUser(anna, NOW, '4cat'), /course · 4cat password · 2 projects/);
  assert.match(describeUser(person(), NOW, '4cat'), /no password yet/);

  const row = renderToStaticMarkup(
    createElement(UserRow, { currentUserId: 'ada', external: FOURCAT, nowMs: NOW, onChanged: noop, user: anna }),
  );
  assert.match(row, /<span class="users-row-source"[^>]*>4cat<\/span>/);
  assert.doesNotMatch(row, /reset link|new link/);

  const plain = renderToStaticMarkup(
    createElement(UserRow, { currentUserId: 'ada', nowMs: NOW, onChanged: noop, user: person() }),
  );
  assert.doesNotMatch(plain, /users-row-source/);
  assert.match(plain, /new link/);
});

test('the database\'s last answer reads as a line', () => {
  const base: ExternalAccountsStatus = {
    label: '4CAT',
    website: null,
    view: 'stepthrough_users',
    paused: false,
    reachable: null,
    problem: null,
    checked_at: null,
    names: null,
  };
  assert.equal(describeStatus(base, NOW), 'not asked since the server started.');
  const answered = { ...base, reachable: true, checked_at: '2026-12-07T11:58:00Z', names: 2 };
  assert.match(describeStatus(answered, NOW), /^answered .+; the view lists 2 names\.$/);
  const down = { ...base, reachable: false, checked_at: '2026-12-07T11:59:30Z', problem: 'ConnectionTimeout: connection timeout expired\nmore' };
  assert.match(describeStatus(down, NOW), /^could not be reached .+: ConnectionTimeout: connection timeout expired$/);
});
