import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { AccountPanel } from '../src/features/account/AccountPanel';
import { ExternalAccountsSettings, describeStatus } from '../src/features/account/ExternalAccountsSettings';
import { LoginScreen } from '../src/features/account/LoginScreen';
import { UserRow, describeUser } from '../src/features/account/UserRow';
import { deletionDateHasCome, externalLabel, externalTagProblem, isExternal, utcDay } from '../src/lib/externalAccounts';
import type { AdminUser, ExternalAccountsInfo, ExternalAccountsStatus, ServerSettings, SessionUser } from '../src/types';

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
  const props = { isLoggingOut: false, open: true, onClose: noop, onLogOut: noop, onOpenUsers: noop, onRenamed: noop };
  const external = renderToStaticMarkup(createElement(AccountPanel, { ...props, user, external: FOURCAT }));
  assert.match(external, /you change your password in <a href="https:\/\/4cat\.example\.org"/);
  assert.doesNotMatch(external, /current password/);

  const local = renderToStaticMarkup(createElement(AccountPanel, { ...props, user: person() }));
  assert.match(local, /current password/);
  assert.doesNotMatch(local, /4cat/);
});

test('people choose the name others see, except in a shared account', () => {
  const props = { isLoggingOut: false, open: true, onClose: noop, onLogOut: noop, onOpenUsers: noop, onRenamed: noop };
  const panel = (user: SessionUser) => renderToStaticMarkup(createElement(AccountPanel, { ...props, user }));
  const external = panel({ ...person({ name: 'ada@example.org', display_name: null }), password_source: 'external' });
  assert.match(external, />ada@example\.org<.*>rename</s);
  assert.match(panel(person({ name: 'ada', display_name: 'Ada L.' })), />Ada L\.<.*>rename<.*ada, /s);
  for (const tag of ['shared', 'visitor']) assert.doesNotMatch(panel(person({ tags: [tag] })), />rename</);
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

test('the deletion date for new accounts is read in UTC, as the server reads it', () => {
  const lateEvening = Date.parse('2026-12-07T23:30:00Z');
  assert.equal(utcDay(lateEvening), '2026-12-07');
  assert.equal(utcDay(lateEvening, 1), '2026-12-08');
  assert.equal(deletionDateHasCome(null, lateEvening), false);
  assert.equal(deletionDateHasCome('2026-12-08', lateEvening), false);
  assert.equal(deletionDateHasCome('2026-12-07', lateEvening), true); // the server makes none on the day itself
  assert.equal(deletionDateHasCome('2026-11-30', lateEvening), true);
});

function settingsColumn(create: boolean, deleteAfter: string | null): string {
  const client = new QueryClient();
  const settings = {
    external_accounts_paused: { value: false, default: false },
    external_accounts_create: { value: create, default: true },
    external_accounts_tags: { value: [], default: [] },
    external_accounts_delete_after: { value: deleteAfter, default: null },
  } as unknown as ServerSettings;
  client.setQueryData(['server-settings'], settings);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(ExternalAccountsSettings, { external: FOURCAT })),
  );
}

test('the settings say when the deletion date has come and no accounts are made any more', () => {
  const passed = settingsColumn(true, '2020-01-01');
  assert.match(passed, /this date has come, so no accounts are made at a first sign-in any more until it is changed\./);
  assert.doesNotMatch(settingsColumn(false, '2020-01-01'), /this date has come/); // none are made anyway
  assert.doesNotMatch(settingsColumn(true, '2099-01-01'), /this date has come/);
  assert.match(settingsColumn(true, null), new RegExp(`min="${utcDay(Date.now(), 1)}"`)); // the picker starts tomorrow
});
