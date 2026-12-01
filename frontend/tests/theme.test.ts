import assert from 'node:assert/strict';
import test from 'node:test';

import { defaultAppPreferences, loadAppPreferences, saveAppPreferences } from '../src/lib/appPreferences';
import { isThemePreference, parseThemeArg, resolveTheme } from '../src/lib/theme';

test('resolveTheme resolves explicit choices and follows system when set to system', () => {
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
});

test('parseThemeArg handles explicit values, aliases, toggle, and rejects unknown values', () => {
  assert.equal(parseThemeArg(''), 'toggle');
  assert.equal(parseThemeArg('   '), 'toggle');
  assert.equal(parseThemeArg('dark'), 'dark');
  assert.equal(parseThemeArg('ON'), 'dark');
  assert.equal(parseThemeArg('light'), 'light');
  assert.equal(parseThemeArg('off'), 'light');
  assert.equal(parseThemeArg('system'), 'system');
  assert.equal(parseThemeArg('auto'), 'system');
  assert.equal(parseThemeArg('sepia'), null);
});

test('isThemePreference validates only system, light, and dark', () => {
  assert.equal(isThemePreference('system'), true);
  assert.equal(isThemePreference('light'), true);
  assert.equal(isThemePreference('dark'), true);
  assert.equal(isThemePreference('auto'), false);
  assert.equal(isThemePreference(undefined), false);
});

test('appPreferences persists theme and defaults legacy v1 entries to system', () => {
  const store = new Map<string, string>();
  const previousStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  });
  try {
    assert.deepEqual(loadAppPreferences(), defaultAppPreferences);
    // Legacy v1 record without theme field stays compatible and defaults to system
    store.set('stepthrough.app-prefs.v1', JSON.stringify({ version: 1, showPerfMonitor: true, warnSmallWindow: false }));
    assert.deepEqual(loadAppPreferences(), { theme: 'system', showPerfMonitor: true, warnSmallWindow: false });

    saveAppPreferences({ theme: 'dark', showPerfMonitor: false, warnSmallWindow: true });
    assert.deepEqual(loadAppPreferences(), { theme: 'dark', showPerfMonitor: false, warnSmallWindow: true });
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: previousStorage });
  }
});
