import { isThemePreference, type ThemePreference } from './theme';

const PREFS_KEY = 'stepthrough.app-prefs.v1';
const PREFS_VERSION = 1;
export const PREFS_CHANGED_EVENT = 'stepthrough:prefs-changed';

export interface AppPreferences {
  theme: ThemePreference;
  showPerfMonitor: boolean;
  /** Cover the page with a note when the window is smaller than it needs; "continue anyway" turns this off. */
  warnSmallWindow: boolean;
}

export const defaultAppPreferences: AppPreferences = {
  theme: 'system',
  showPerfMonitor: false,
  warnSmallWindow: true,
};

export function loadAppPreferences(): AppPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...defaultAppPreferences };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || parsed['version'] !== PREFS_VERSION) {
      return { ...defaultAppPreferences };
    }
    return {
      theme: isThemePreference(parsed['theme']) ? parsed['theme'] : 'system',
      showPerfMonitor: parsed['showPerfMonitor'] === true,
      warnSmallWindow: parsed['warnSmallWindow'] !== false,
    };
  } catch {
    return { ...defaultAppPreferences };
  }
}

export function saveAppPreferences(prefs: AppPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ version: PREFS_VERSION, ...prefs }));
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PREFS_CHANGED_EVENT));
  }
}
