export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function resolveTheme(pref: ThemePreference, systemDark: boolean): ResolvedTheme {
  return pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;
}

export function parseThemeArg(raw: string): ThemePreference | 'toggle' | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return 'toggle';
  if (lower === 'dark' || lower === 'on') return 'dark';
  if (lower === 'light' || lower === 'off') return 'light';
  if (lower === 'system' || lower === 'auto') return 'system';
  return null;
}

export function systemPrefersDark(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

export function applyThemeToDocument(pref: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(pref, systemPrefersDark());
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePref = pref;
    document.documentElement.style.colorScheme = resolved;
  }
  return resolved;
}
