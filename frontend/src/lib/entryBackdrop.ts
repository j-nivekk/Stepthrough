// Start-screen ASCII backdrop state: random and automatic per browser session, with on-browser control via
// the command bar (/set backdrop). Kept strictly in sessionStorage (never in user/app preferences), so each new
// session picks a fresh scene automatically while choices made in the bar stay for the session.

export const BACKDROP_SCENES = ['fields', 'cards', 'trails', 'strips', 'scan', 'topo'] as const;
export type BackdropScene = (typeof BACKDROP_SCENES)[number];
export type BackdropCommandArg = 'toggle' | 'on' | 'off' | 'random' | BackdropScene;

export const BACKDROP_SCENE_NOTES: Record<BackdropScene, string> = {
  fields: 'velocity-reactive dwell telemetry',
  cards: 'soft-focus settling wireframes',
  trails: 'paired stepping footprints and milestones',
  strips: 'parallax filmstrip reels',
  scan: 'resolving text-recognition field',
  topo: 'dwell-time elevation contours',
};

export interface EntryBackdropState {
  enabled: boolean;
  scene: BackdropScene;
}

const SESSION_KEY = 'stepthrough.entry-backdrop.v1';
const LAST_SCENE_KEY = 'stepthrough.entry-backdrop.last';
export const BACKDROP_CHANGED_EVENT = 'stepthrough:backdrop-changed';

/** In-memory mirror used when sessionStorage is unavailable (tests, restricted frames). */
let fallbackState: EntryBackdropState | null = null;

export function isBackdropScene(value: unknown): value is BackdropScene {
  return typeof value === 'string' && (BACKDROP_SCENES as readonly string[]).includes(value);
}

/** Pick a random scene, avoiding an immediate repeat of `avoid` when possible. */
export function pickRandomBackdropScene(avoid?: BackdropScene | null, rng: () => number = Math.random): BackdropScene {
  const pool = avoid ? BACKDROP_SCENES.filter((scene) => scene !== avoid) : BACKDROP_SCENES;
  const index = Math.floor(Math.max(0, Math.min(0.999999, rng())) * pool.length);
  return pool[index] ?? BACKDROP_SCENES[0];
}

function readLastSceneHint(): BackdropScene | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_SCENE_KEY) : null;
    return isBackdropScene(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writeLastSceneHint(scene: BackdropScene): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_SCENE_KEY, scene);
  } catch {
    // ignore storage errors
  }
}

function readStoredState(): EntryBackdropState | null {
  try {
    if (typeof sessionStorage === 'undefined') return fallbackState;
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || !isBackdropScene(parsed.scene)) return null;
    return {
      enabled: parsed.enabled !== false,
      scene: parsed.scene,
    };
  } catch {
    return fallbackState;
  }
}

function writeStoredState(next: EntryBackdropState): void {
  fallbackState = next;
  writeLastSceneHint(next.scene);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(BACKDROP_CHANGED_EVENT, { detail: next }));
  }
}

/** Current session backdrop state, picking a random scene once at the start of a new browser session. */
export function getEntryBackdropState(rng: () => number = Math.random): EntryBackdropState {
  const existing = readStoredState();
  if (existing) {
    fallbackState = existing;
    return existing;
  }
  const initial: EntryBackdropState = {
    enabled: true,
    scene: pickRandomBackdropScene(readLastSceneHint(), rng),
  };
  writeStoredState(initial);
  return initial;
}

/** Reset the in-memory fallback (for tests). */
export function resetEntryBackdropMemory(): void {
  fallbackState = null;
}

/** Parse what was typed after /set backdrop: empty toggles on/off, or on, off, random, or a scene name. */
export function parseBackdropArg(raw: string): BackdropCommandArg | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return 'toggle';
  if (lower === 'on' || lower === 'off' || lower === 'random') return lower;
  if (isBackdropScene(lower)) return lower;
  return null;
}

/** Apply a /set backdrop command to the current browser session and return the updated state + confirmation line. */
export function applyBackdropCommand(
  raw: string,
  rng: () => number = Math.random,
): { state: EntryBackdropState; message: string } | null {
  const parsed = parseBackdropArg(raw);
  if (!parsed) return null;
  const current = getEntryBackdropState(rng);

  let next: EntryBackdropState;
  let message: string;
  if (parsed === 'toggle') {
    next = { enabled: !current.enabled, scene: current.scene };
    message = next.enabled ? `backdrop: ${next.scene}` : 'backdrop: off';
  } else if (parsed === 'off') {
    next = { enabled: false, scene: current.scene };
    message = 'backdrop: off';
  } else if (parsed === 'on') {
    next = { enabled: true, scene: current.scene };
    message = `backdrop: ${next.scene}`;
  } else if (parsed === 'random') {
    const picked = pickRandomBackdropScene(current.scene, rng);
    next = { enabled: true, scene: picked };
    message = `backdrop: ${picked} (random)`;
  } else {
    next = { enabled: true, scene: parsed };
    message = `backdrop: ${parsed}`;
  }

  writeStoredState(next);
  return { state: next, message };
}
