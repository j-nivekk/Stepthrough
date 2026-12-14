// The command bar's commands (components/CommandBar.tsx): typed after a slash, completed as they are typed. This file is
// the list of every command, with what it takes, and the pure work of reading and completing what is typed. What a
// command does is given by the part of the page it belongs to, while that part is shown (lib/commandRegistry.tsx): so
// the bar offers only what can be done where one is.

export type CommandGroup = 'everywhere' | 'analysis' | 'parameters' | 'playback' | 'steps' | 'pathway';

/** Order of groups when browsing `/` or `/help`: most specific to the current view first. */
export const CONTEXT_GROUP_ORDER: readonly CommandGroup[] = [
  'pathway',
  'steps',
  'playback',
  'analysis',
  'parameters',
  'everywhere',
];

/** Where the commands of a group can be used, for a command typed elsewhere ("/zoom works in the pathway"). */
export const GROUP_PLACE: Record<CommandGroup, string> = {
  everywhere: 'everywhere',
  analysis: 'on the analysis page of a project',
  parameters: 'on the analysis page of a project',
  playback: 'while a video is open',
  steps: 'in the steps of a finished run',
  pathway: 'in the pathway',
};

export type ArgKind = 'choice' | 'number' | 'text' | 'steps' | 'time' | 'frames';

export interface ArgSpec {
  /** As shown in the bar, between ‹ and ›. */
  label: string;
  kind: ArgKind;
  /** The choices a choice has always; a handler may add its own (names of runs, of videos). */
  choices?: readonly string[];
  /** For numbers: the unit after them, and the bounds. */
  unit?: string;
  min?: number;
  max?: number;
  /** A number that may also be "fit". */
  fit?: boolean;
  /** May be left out (the command then does its plain thing: toggle, the active step, defaults of the project). */
  optional?: boolean;
}

export interface CommandSpec {
  name: string;
  /** Short forms, typed exactly as they are (/a, /gg, /G). */
  aliases?: readonly string[];
  group: CommandGroup;
  /** A few words on what it does. */
  summary: string;
  /** Extra search terms that surface this command (e.g. "ocr", "stack"). */
  keywords?: readonly string[];
  arg?: ArgSpec;
}

const ON_OFF = ['on', 'off'] as const;

/** Every command, in the order the bar lists them when nothing narrows them down. */
export const COMMANDS: readonly CommandSpec[] = [
  // everywhere
  { name: 'top', aliases: ['gg'], group: 'everywhere', summary: 'the top of the page' },
  { name: 'end', aliases: ['G'], group: 'everywhere', summary: 'the end of the page' },
  { name: 'projects', group: 'everywhere', summary: 'the list of projects' },
  { name: 'project', group: 'everywhere', summary: 'open a project', arg: { label: 'name', kind: 'choice' } },
  { name: 'import', group: 'everywhere', summary: 'add videos to this project' },
  { name: 'analysis', group: 'everywhere', summary: 'open analysis for this project' },
  {
    name: 'exportproject',
    group: 'everywhere',
    summary: 'download a project file with its videos and runs',
    arg: { label: 'project name', kind: 'choice', optional: true },
  },
  {
    name: 'deleteproject',
    aliases: ['rmproject'],
    group: 'everywhere',
    summary: 'delete a project and its videos and runs',
    keywords: ['delete', 'rm', 'remove'],
    arg: { label: 'project name', kind: 'choice', optional: true },
  },
  { name: 'settings', group: 'everywhere', summary: 'open settings' },
  {
    name: 'theme',
    aliases: ['darkmode'],
    group: 'everywhere',
    summary: 'colour theme: dark, light, or system',
    keywords: ['dark', 'light', 'night', 'appearance', 'colour', 'color', 'mode'],
    arg: { label: 'dark, light or system', kind: 'choice', choices: ['dark', 'light', 'system'], optional: true },
  },
  {
    name: 'backdrop',
    aliases: ['bg'],
    group: 'everywhere',
    summary: 'start screen backdrop: on, off, random, or a scene',
    keywords: ['animation', 'ascii', 'background', 'fields', 'cards', 'trails', 'strips', 'scan', 'topo'],
    arg: {
      label: 'on, off, random or scene',
      kind: 'choice',
      choices: ['on', 'off', 'random', 'fields', 'cards', 'trails', 'strips', 'scan', 'topo'],
      optional: true,
    },
  },
  { name: 'about', group: 'everywhere', summary: 'open about' },
  { name: 'help', aliases: ['?'], group: 'everywhere', summary: 'what can be typed here' },
  { name: 'keys', aliases: ['map'], group: 'everywhere', summary: 'the keyboard shortcuts' },
  // the analysis page
  { name: 'video', group: 'analysis', summary: 'select a video', arg: { label: 'name', kind: 'choice' } },
  { name: 'preview', group: 'analysis', summary: 'open the video preview', arg: { label: 'video name', kind: 'choice', optional: true } },
  { name: 'goto', group: 'analysis', summary: 'jump to a section of the analysis page', arg: { label: 'section', kind: 'choice' } },
  {
    name: 'run',
    group: 'analysis',
    summary: 'open a run of the video',
    arg: { label: 'number or name', kind: 'choice', choices: ['next', 'previous'] },
  },
  {
    name: 'deleterun',
    aliases: ['rmrun', 'deleteruns', 'rmruns'],
    group: 'analysis',
    summary: 'delete a run, selected runs, or all runs of the video',
    keywords: ['delete', 'rm', 'remove', 'task', 'tasks'],
    arg: { label: 'run, selected or all', kind: 'choice', choices: ['selected', 'all'], optional: true },
  },
  {
    name: 'tasks',
    group: 'analysis',
    summary: 'which tasks show',
    arg: { label: 'filter', kind: 'choice', choices: ['all', 'active', 'completed', 'failed'] },
  },
  { name: 'compare', group: 'analysis', summary: 'compare the runs of the video' },
  {
    name: 'exportruns',
    group: 'analysis',
    summary: 'download ZIP exports for multiple runs',
    arg: { label: 'selected, video or completed', kind: 'choice', choices: ['selected', 'video', 'completed'] },
  },
  {
    name: 'export',
    aliases: ['exportrun', 'w'],
    group: 'analysis',
    summary: 'download the open run as a ZIP',
    arg: { label: 'accepted or all', kind: 'choice', choices: ['accepted', 'all'] },
  },
  { name: 'fold', aliases: ['review'], group: 'analysis', summary: 'review mode (fold videos, parameters and tasks)', keywords: ['hide', 'setup', 'layout'] },
  { name: 'unfold', aliases: ['workspace'], group: 'analysis', summary: 'workspace mode (open videos, parameters and tasks)', keywords: ['show', 'setup', 'layout'] },
  { name: 'analyse', aliases: ['analyze'], group: 'analysis', summary: 'start an analysis, as "run analysis"' },
  // parameters
  { name: 'type', group: 'parameters', summary: 'recording type', arg: { label: 'type', kind: 'choice', choices: ['phone', 'computer'] } },
  { name: 'min', group: 'parameters', summary: 'minimum time on screen', arg: { label: 'milliseconds', kind: 'number', unit: 'ms', min: 100, max: 10_000 } },
  { name: 'change', group: 'parameters', summary: 'smallest change', arg: { label: 'percent', kind: 'number', unit: '%', min: 0.01, max: 25 } },
  { name: 'statusbar', group: 'parameters', summary: 'phone status bar', arg: { label: 'include or ignore', kind: 'choice', choices: ['include', 'ignore'] } },
  { name: 'scrolling', group: 'parameters', summary: 'each stop, or merge stops', arg: { label: 'each or merge', kind: 'choice', choices: ['each', 'merge'] } },
  { name: 'typing', group: 'parameters', summary: 'group typing', arg: { label: 'on or off', kind: 'choice', choices: ON_OFF, optional: true } },
  { name: 'opening', group: 'parameters', summary: 'opening screen', arg: { label: 'on or off', kind: 'choice', choices: ON_OFF, optional: true } },
  { name: 'text', group: 'parameters', summary: 'read text (asks first)', keywords: ['ocr'], arg: { label: 'on or off', kind: 'choice', choices: ON_OFF, optional: true } },
  { name: 'threshold', group: 'parameters', summary: 'pixel threshold (advanced)', arg: { label: '× noise', kind: 'number', unit: '× noise', min: 1, max: 20 } },
  { name: 'rate', group: 'parameters', summary: 'analysis rate (advanced)', arg: { label: 'fps', kind: 'number', unit: 'fps', min: 2, max: 30 } },
  {
    name: 'preset',
    group: 'parameters',
    summary: 'save current parameters or copy preset text',
    keywords: ['save', 'copy', 'defaults'],
    arg: { label: 'project, universal or copy', kind: 'choice', choices: ['project', 'universal', 'copy'] },
  },
  {
    name: 'defaults',
    group: 'parameters',
    summary: 'parameters back to defaults',
    keywords: ['reset', 'preset'],
    arg: { label: 'project or universal', kind: 'choice', choices: ['project', 'universal'], optional: true },
  },
  { name: 'hints', group: 'parameters', summary: 'show or hide the hints', arg: { label: 'on or off', kind: 'choice', choices: ON_OFF, optional: true } },
  // playback
  { name: 'play', group: 'playback', summary: 'play the video' },
  { name: 'pause', group: 'playback', summary: 'pause the video' },
  { name: 'seek', group: 'playback', summary: 'go to a moment', arg: { label: 'time, as 1:23 or 83.5', kind: 'time' } },
  { name: 'frame', group: 'playback', summary: 'step frames forward or back', arg: { label: '+n or -n', kind: 'frames', optional: true } },
  { name: 'speed', group: 'playback', summary: 'playback speed', arg: { label: 'speed', kind: 'choice', choices: ['0.5', '1', '1.5', '2'] } },
  { name: 'mark', group: 'playback', summary: 'add a step at this moment' },
  { name: 'player', group: 'playback', summary: 'size of the video', arg: { label: 'size', kind: 'choice', choices: ['small', 'medium', 'large'] } },
  { name: 'closepreview', aliases: ['q'], group: 'playback', summary: 'close the video preview', keywords: ['hide', 'video'] },
  // steps
  {
    name: 'step',
    group: 'steps',
    summary: 'go to a step or screen (or type its number, s# or c#)',
    arg: { label: 'number, s#, c#, next, first…', kind: 'steps', choices: ['next', 'previous', 'first', 'last', 'pending'] },
  },
  { name: 'nextstep', aliases: ['next'], group: 'steps', summary: 'go to the next visible step' },
  { name: 'prevstep', aliases: ['prev'], group: 'steps', summary: 'go to the previous visible step' },
  { name: 'firststep', group: 'steps', summary: 'go to the first visible step' },
  { name: 'laststep', group: 'steps', summary: 'go to the last visible step' },
  { name: 'pending', group: 'steps', summary: 'the next step not yet decided' },
  {
    name: 'accept',
    aliases: ['a'],
    group: 'steps',
    summary: 'accept steps, a scope, selected, or active',
    arg: { label: 'steps, all, shown, pending…', kind: 'steps', choices: ['all', 'shown', 'pending', 'rejected', 'selected'], optional: true },
  },
  {
    name: 'reject',
    aliases: ['r'],
    group: 'steps',
    summary: 'reject steps, a scope, selected, or active',
    arg: { label: 'steps, all, shown, pending…', kind: 'steps', choices: ['all', 'shown', 'pending', 'accepted', 'selected'], optional: true },
  },
  {
    name: 'reset',
    aliases: ['u'],
    group: 'steps',
    summary: 'back to undecided: steps, a scope, selected, or active',
    arg: { label: 'steps, all, shown, accepted…', kind: 'steps', choices: ['all', 'shown', 'accepted', 'rejected', 'selected'], optional: true },
  },
  {
    name: 'select',
    aliases: ['x'],
    group: 'steps',
    summary: 'select steps',
    arg: {
      label: 'steps, all, none, invert, pending…',
      kind: 'steps',
      choices: ['all', 'none', 'invert', 'pending', 'accepted', 'rejected'],
      optional: true,
    },
  },
  {
    name: 'filter',
    group: 'steps',
    summary: 'which steps show',
    arg: { label: 'filter', kind: 'choice', choices: ['all', 'pending', 'accepted', 'rejected'] },
  },
  { name: 'view', group: 'steps', summary: 'step layout', arg: { label: 'layout', kind: 'choice', choices: ['grid', 'list', 'gallery'] } },
  { name: 'size', group: 'steps', summary: 'size of the step images', arg: { label: 'pixels or fit', kind: 'number', unit: 'px', min: 120, max: 420, fit: true } },
  { name: 'find', group: 'steps', summary: 'steps with this text on the screen', keywords: ['search', 'ocr', 'text'], arg: { label: 'text', kind: 'text', optional: true } },
  { name: 'title', group: 'steps', summary: 'title the active step', arg: { label: 'text', kind: 'text' } },
  { name: 'note', group: 'steps', summary: 'annotate the active step', arg: { label: 'text', kind: 'text' } },
  { name: 'popup', group: 'steps', summary: 'mark active or selected steps as a pop-up', keywords: ['modal', 'overlay', 'dialog'], arg: { label: 'on or off', kind: 'choice', choices: ON_OFF, optional: true } },
  { name: 'same', group: 'steps', summary: 'stack with an earlier step, or auto', keywords: ['stack', 'screen', 'automatic'], arg: { label: 'step or auto', kind: 'steps', choices: ['auto'] } },
  { name: 'newscreen', group: 'steps', summary: 'the active step is a new screen', keywords: ['stack', 'screen', 'unstack'] },
  { name: 'playfrom', aliases: ['p'], group: 'steps', summary: 'play the video from the active step' },
  { name: 'readtext', group: 'steps', summary: 'read the text of the run (asks first)', keywords: ['ocr'] },
  { name: 'pathway', group: 'steps', summary: 'to the pathway' },
  // pathway
  { name: 'steps', group: 'pathway', summary: 'back to the steps' },
  { name: 'boxes', group: 'pathway', summary: 'what a box stands for', arg: { label: 'screens or steps', kind: 'choice', choices: ['screens', 'steps'] } },
  { name: 'notes', group: 'pathway', summary: 'where notes go', arg: { label: 'under, key or off', kind: 'choice', choices: ['under', 'key', 'off'] } },
  { name: 'detours', group: 'pathway', summary: 'optional detours', arg: { label: 'counted or out', kind: 'choice', choices: ['counted', 'out'] } },
  { name: 'times', group: 'pathway', summary: 'the time of each visit', arg: { label: 'on or off', kind: 'choice', choices: ON_OFF, optional: true } },
  { name: 'legend', group: 'pathway', summary: 'title and legend', arg: { label: 'on or off', kind: 'choice', choices: ON_OFF, optional: true } },
  { name: 'phases', group: 'pathway', summary: 'the list of phases' },
  { name: 'zoom', group: 'pathway', summary: 'size of the figure', arg: { label: 'percent or fit', kind: 'number', unit: '%', min: 25, max: 150, fit: true } },
  { name: 'download', aliases: ['exportfigure'], group: 'pathway', summary: 'download the pathway figure', keywords: ['svg', 'png', 'figure'], arg: { label: 'png or svg', kind: 'choice', choices: ['png', 'svg'] } },
  { name: 'undo', group: 'pathway', summary: 'undo the last pathway change', keywords: ['back', 'revert'] },
  { name: 'tutorial', group: 'pathway', summary: 'the pathway tutorial' },
];

/** One screenshot thumbnail shown in the command bar's live preview strip. */
export interface CommandPreviewItem {
  imageUrl: string;
  label: string;
  meta?: string;
  title?: string;
  status?: 'accepted' | 'rejected' | 'pending';
}

/** Live visual preview of the step(s) or screen(s) a command will act on. */
export interface CommandPreview {
  items: CommandPreviewItem[];
  /** Total targets matched (when larger than `items.length`, the strip shows "+N more"). */
  total: number;
  heading?: string;
}

/** What a command does here; given by the part of the page it belongs to (lib/commandRegistry.tsx). */
export interface CommandHandler {
  /** Do it. A text says what was done; { problem } why it was not. */
  run: (arg: string) => CommandOutcome | Promise<CommandOutcome>;
  /** Choices beyond the command's own (names of runs, videos, projects), with a note on each. */
  choices?: () => Array<{ value: string; note?: string; suggest?: boolean }>;
  /** The value now, shown while the argument is typed and put in with Tab. */
  current?: () => string | null;
  /** The value restored by resetting this control. */
  defaultValue?: () => string;
  /** Why this argument will not do, before Enter. */
  check?: (arg: string) => string | null;
  /** What this argument will touch ("steps 3 to 7, 5 steps"). */
  describe?: (arg: string) => string | null;
  /** Live thumbnail preview of the screen(s) or step(s) this argument will touch. */
  preview?: (arg: string) => CommandPreview | null;
  /** Prompt requiring inline confirmation (Enter / y) before running; null runs immediately. */
  confirm?: (arg: string) => string | null;
}

export type CommandOutcome = string | void | { problem: string };

export type HandlerLookup = (name: string) => CommandHandler | undefined;

// ── reading what is typed ──────────────────────────────────────────────────────────────────────────────────────────

/** A command line: its name (without the slash) and its argument, and whether a space ended the name. */
export function parseLine(line: string): { name: string; arg: string; named: boolean } {
  const text = line.replace(/^\s*\/?/, '');
  const space = text.search(/\s/);
  if (space < 0) return { name: text, arg: '', named: false };
  return { name: text.slice(0, space), arg: text.slice(space).trim(), named: true };
}

/** Whether a typed command name is a bare step/screen/candidate jump: /30, /13a, /s5, /c14. */
export function isStepShorthand(name: string): boolean {
  return /^(?:\d+[a-z]*|[sc]\d+)$/i.test(name);
}

/** The command a typed name stands for: a short form as typed, else a name in any case, else a step/screen/candidate jump as /step. */
export function findCommand(name: string): CommandSpec | null {
  if (!name) return null;
  const byAlias = COMMANDS.find((command) => command.aliases?.includes(name));
  if (byAlias) return byAlias;
  const lower = name.toLowerCase();
  const byName = COMMANDS.find((command) => command.name === lower);
  if (byName) return byName;
  if (isStepShorthand(name)) return COMMANDS.find((command) => command.name === 'step') ?? null;
  return null;
}

/** "1:23", "1:02:03" or "83.5" (seconds) as milliseconds. */
export function parseTime(text: string): number | null {
  const parts = text.trim().split(':');
  if (!parts.length || parts.length > 3 || parts.some((part) => !/^\d+(\.\d+)?$/.test(part))) return null;
  const seconds = parts.reduce((total, part) => total * 60 + Number(part), 0);
  const milliseconds = Math.round(seconds * 1000);
  return Number.isSafeInteger(milliseconds) ? milliseconds : null;
}

/** "+5", "-3" or "5" as a number of frames; nothing typed is one forward. */
export function parseFrames(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return 1;
  const frames = Number(trimmed);
  return /^[+-]?\d+$/.test(trimmed) && Number.isSafeInteger(frames) ? frames : null;
}

/** "3-7, 9" or "3,5,9" as the numbers, in order and once each; null when it is not such a list. */
export function parseStepList(text: string): number[] | null {
  const pieces = text.trim().replace(/\s*-\s*/g, '-').split(/[,\s]+/).filter(Boolean);
  if (!pieces.length) return null;
  const numbers = new Set<number>();
  for (const piece of pieces) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(piece);
    if (!range) return null;
    const from = Number(range[1]);
    const to = range[2] === undefined ? from : Number(range[2]);
    const [low, high] = from <= to ? [from, to] : [to, from];
    if (!Number.isSafeInteger(high) || high - low > 10_000) return null;
    for (let value = low; value <= high; value += 1) numbers.add(value);
    if (numbers.size > 10_001) return null;
  }
  return [...numbers];
}

/** A single parsed reference to a step, detour step, pathway screen, or immutable candidate. */
export type StepTarget =
  | { kind: 'step'; number: number }
  | { kind: 'pathStep'; label: string }
  | { kind: 'screen'; index: number }
  | { kind: 'candidate'; index: number };

function lettersToOrdinal(letters: string): number | null {
  if (!letters || letters.length > 3) return null;
  let value = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i) - 96;
    if (code < 1 || code > 26) return null;
    value = value * 26 + code;
  }
  return value;
}

function ordinalToLetters(count: number): string {
  let remaining = count;
  let out = '';
  while (remaining > 0) {
    const rest = (remaining - 1) % 26;
    remaining = Math.floor((remaining - 1) / 26);
    out = String.fromCharCode(97 + rest) + out;
  }
  return out;
}

function targetKey(target: StepTarget): string {
  switch (target.kind) {
    case 'step':
      return `step:${target.number}`;
    case 'pathStep':
      return `pathStep:${target.label}`;
    case 'screen':
      return `screen:${target.index}`;
    case 'candidate':
      return `candidate:${target.index}`;
  }
}

/**
 * Parse unified step, screen, detour, and candidate targets:
 * "12", "3-7", "start-2", "13a", "13a-d", "s5", "screen 5-7", "c14", "candidate 3-5", or mixed lists ("s3, 12, c19").
 */
export function parseStepTargets(text: string): StepTarget[] | null {
  const raw = text.trim().toLowerCase().replace(/–/g, '-');
  if (!raw) return null;

  // Whole-phrase namespace prefixes: "candidate 3-5, 9" or "screen 5-7"
  if (/^candidates?\s+/.test(raw)) {
    const rest = raw.replace(/^candidates?\s+/, '').replace(/\bstart\b/g, '0');
    const numbers = parseStepList(rest);
    if (numbers) return numbers.map((index) => ({ kind: 'candidate', index }));
  }
  if (/^screens?\s+/.test(raw)) {
    const rest = raw.replace(/^screens?\s+/, '');
    const numbers = parseStepList(rest);
    if (numbers) return numbers.map((index) => ({ kind: 'screen', index }));
  }

  const normalized = raw
    .replace(/\bscreens?\s+(\d+)/g, 's$1')
    .replace(/\bcandidates?\s+(\d+)/g, 'c$1')
    .replace(/\bstart\b/g, '0')
    .replace(/\s*-\s*/g, '-');
  const pieces = normalized.split(/[,\s]+/).filter(Boolean);
  if (!pieces.length) return null;

  const targets: StepTarget[] = [];
  const seen = new Set<string>();
  const add = (target: StepTarget): boolean => {
    const key = targetKey(target);
    if (seen.has(key)) return true;
    if (targets.length >= 10_001) return false;
    seen.add(key);
    targets.push(target);
    return true;
  };

  for (const piece of pieces) {
    const prefixed = /^([sc])(\d+)(?:-\1?(\d+))?$/.exec(piece);
    if (prefixed) {
      const kind = prefixed[1] === 's' ? 'screen' : 'candidate';
      const from = Number(prefixed[2]);
      const to = prefixed[3] === undefined ? from : Number(prefixed[3]);
      const [low, high] = from <= to ? [from, to] : [to, from];
      if (!Number.isSafeInteger(high) || high - low > 10_000) return null;
      for (let index = low; index <= high; index += 1) {
        if (!add({ kind, index })) return null;
      }
      continue;
    }

    const plain = /^(\d+)(?:-(\d+))?$/.exec(piece);
    if (plain) {
      const from = Number(plain[1]);
      const to = plain[2] === undefined ? from : Number(plain[2]);
      const [low, high] = from <= to ? [from, to] : [to, from];
      if (!Number.isSafeInteger(high) || high - low > 10_000) return null;
      for (let number = low; number <= high; number += 1) {
        if (!add({ kind: 'step', number })) return null;
      }
      continue;
    }

    const detourSingle = /^(\d+)([a-z]+)$/.exec(piece);
    if (detourSingle) {
      const base = Number(detourSingle[1]);
      const ordinal = lettersToOrdinal(detourSingle[2]);
      if (!Number.isSafeInteger(base) || ordinal === null) return null;
      if (!add({ kind: 'pathStep', label: `${base}${detourSingle[2]}` })) return null;
      continue;
    }

    const detourRange = /^(\d+)([a-z]+)-(?:(\d+))?([a-z]+)$/.exec(piece);
    if (detourRange) {
      const base = Number(detourRange[1]);
      const endBase = detourRange[3] === undefined ? base : Number(detourRange[3]);
      const fromOrd = lettersToOrdinal(detourRange[2]);
      const toOrd = lettersToOrdinal(detourRange[4]);
      if (!Number.isSafeInteger(base) || base !== endBase || fromOrd === null || toOrd === null) return null;
      const [low, high] = fromOrd <= toOrd ? [fromOrd, toOrd] : [toOrd, fromOrd];
      if (high - low > 500) return null;
      for (let ord = low; ord <= high; ord += 1) {
        if (!add({ kind: 'pathStep', label: `${base}${ordinalToLetters(ord)}` })) return null;
      }
      continue;
    }

    const baseToDetour = /^(\d+)-(\d+)([a-z]+)$/.exec(piece);
    if (baseToDetour) {
      const base = Number(baseToDetour[1]);
      const endBase = Number(baseToDetour[2]);
      const toOrd = lettersToOrdinal(baseToDetour[3]);
      if (!Number.isSafeInteger(base) || base !== endBase || toOrd === null || toOrd > 500) return null;
      if (!add({ kind: 'step', number: base })) return null;
      for (let ord = 1; ord <= toOrd; ord += 1) {
        if (!add({ kind: 'pathStep', label: `${base}${ordinalToLetters(ord)}` })) return null;
      }
      continue;
    }

    return null;
  }

  return targets.length ? targets : null;
}

/** Resolve the opening screen, or numbers in the step or candidate namespace. */
export function parseStepReference(text: string): { numbers: number[]; candidates: boolean } | null {
  const value = text.trim().toLowerCase();
  const candidates = /^candidates?\s+/.test(value);
  const numbers = parseStepList(value.replace(/^candidates?\s+/, '').replace(/\bstart\b/g, '0'));
  return numbers ? { numbers, candidates } : null;
}

/** A choice typed in full, or the unique prefix or substring match of one choice. */
export function matchChoice(text: string, choices: readonly string[]): string | null {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  if (!lower) return null;
  const exact = choices.filter((choice) => choice.toLowerCase() === lower);
  if (exact.length) return exact.find((choice) => choice === trimmed) ?? (exact.length === 1 ? exact[0] : null);
  const starting = choices.filter((choice) => choice.toLowerCase().startsWith(lower));
  if (starting.length === 1) return starting[0];
  if (starting.length > 1) return null;
  const containing = choices.filter((choice) => choice.toLowerCase().includes(lower));
  return containing.length === 1 ? containing[0] : null;
}

function formatBound(value: number): string {
  return Number.isInteger(value) ? value.toLocaleString('en-GB') : String(value);
}

/** Why an argument will not do for the command, from what it takes; null when it will (or the handler is to say). */
export function argProblem(spec: CommandSpec, arg: string, choices: readonly string[]): string | null {
  const take = spec.arg;
  if (!take) return arg ? `/${spec.name} takes nothing after it` : null;
  if (!arg) return take.optional ? null : `/${spec.name} needs ${take.label}`;
  const lower = arg.trim().toLowerCase();
  switch (take.kind) {
    case 'choice': {
      const pool = choices.length ? choices : (take.choices ?? []);
      if (matchChoice(arg, pool)) return null;
      if (pool.some((choice) => choice.toLowerCase().includes(lower))) {
        return 'choose a match with the arrow keys or type its full name';
      }
      const examples = pool.length > SUGGESTIONS ? pool.slice(0, SUGGESTIONS).join(', ') + ', …' : pool.join(', ');
      return `${arg} is not one of: ${examples}`;
    }
    case 'number': {
      if (take.fit && 'fit'.startsWith(lower)) return null;
      const value = Number(arg.replace(/\s*(ms|%|px|fps)$/i, ''));
      if (!Number.isFinite(value)) return `${arg} is not a number`;
      if (take.min !== undefined && value < take.min) return `at least ${formatBound(take.min)}${take.unit ? ` ${take.unit}` : ''}`;
      if (take.max !== undefined && value > take.max) return `at most ${formatBound(take.max)}${take.unit ? ` ${take.unit}` : ''}`;
      return null;
    }
    case 'time':
      return parseTime(arg) === null ? 'a time, as 1:23 or 83.5' : null;
    case 'frames':
      return parseFrames(arg) === null ? 'a number of frames, as +5 or -3' : null;
    case 'steps': {
      const pool = choices.length ? choices : (take.choices ?? []);
      if (pool.length && matchChoice(arg, pool)) return null;
      if (parseStepTargets(arg) !== null) return null;
      if (pool.length && lower && pool.some((choice) => choice.toLowerCase().includes(lower))) {
        return 'choose a match with the arrow keys or type its full name';
      }
      return 'step, screen or candidate numbers, as 12, 3-7, s5 or c14';
    }
    default:
      return null;
  }
}

/** A number argument as a number ("450", "450 ms"), or "fit" as null. */
export function argNumber(arg: string): number | null {
  if ('fit'.startsWith(arg.trim().toLowerCase()) && arg.trim()) return null;
  return Number(arg.replace(/\s*(ms|%|px|fps)$/i, ''));
}

// ── completing what is typed ───────────────────────────────────────────────────────────────────────────────────────

export interface Suggestion {
  /** The line the bar holds once this is taken (Tab, or Enter on it). */
  line: string;
  /** Primary text in the mono face: "/accept", or a choice value. */
  label: string;
  /** Optional argument signature shown muted after the command name: "[‹steps, all, shown…›]". */
  argLabel?: string;
  /** Short forms shown inline beside the command name. */
  aliases?: readonly string[];
  /** A few words, in Inter. */
  note: string;
  /** True when this choice is the currently active setting. */
  current?: boolean;
  /** Character span [start, end) inside `label` matching the query, for highlighting. */
  matchRange?: readonly [number, number];
  /** Command group, used to render section headers when browsing `/`. */
  group?: CommandGroup;
  /** Not usable here: shown dimmed, with where it is. */
  elsewhere?: string;
}

export interface BarState {
  /** Commands while the name is typed; the argument's choices once it is followed by a space. */
  mode: 'commands' | 'argument';
  spec: CommandSpec | null;
  items: Suggestion[];
  /** The rest of the best match, shown in grey after what is typed and added with Tab. */
  ghost: string;
  /** What the argument takes, and the value now ("milliseconds, 100 to 10,000 ms; now 450"). */
  hint: string | null;
  /** What the argument will touch. */
  detail: string | null;
  /** Live visual preview of the step(s) or screen(s) affected. */
  preview: CommandPreview | null;
  /** Why Enter will not run it, when it will not. */
  problem: string | null;
}

/** How many suggestions the list shows at most when filtering. */
export const SUGGESTIONS = 10;

export function argSignature(spec: CommandSpec): string | undefined {
  if (!spec.arg) return undefined;
  return spec.arg.optional ? `[‹${spec.arg.label}›]` : `‹${spec.arg.label}›`;
}

export function argTemplate(spec: CommandSpec): string {
  const sig = argSignature(spec);
  return sig ? `/${spec.name} ${sig}` : `/${spec.name}`;
}

export function choicesOf(spec: CommandSpec, handler: CommandHandler | undefined): Array<{ value: string; note?: string; suggest?: boolean }> {
  const own = (spec.arg?.choices ?? (spec.arg?.fit ? ['fit'] : [])).map((value) => ({ value }));
  const more = handler?.choices?.() ?? [];
  const seen = new Set<string>();
  return [...more, ...own].filter((choice) => {
    const key = choice.value;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function numberHint(take: ArgSpec): string {
  const unit = take.unit ? ` ${take.unit}` : '';
  const range =
    take.min !== undefined && take.max !== undefined ? `${formatBound(take.min)} to ${formatBound(take.max)}${unit}` : take.label;
  return take.fit ? `${range}, or fit` : range;
}

function commandMatch(command: CommandSpec, name: string, lower: string): { tier: number; range?: readonly [number, number] } | null {
  if (!name) return { tier: 0 };
  if (command.name === lower) return { tier: 0, range: [1, 1 + lower.length] };
  if (command.aliases?.includes(name)) return { tier: 0 };
  if (command.name.startsWith(lower)) return { tier: 1, range: [1, 1 + lower.length] };
  if (command.aliases?.some((alias) => alias.toLowerCase().startsWith(lower))) return { tier: 2 };
  const nameAt = command.name.indexOf(lower);
  if (nameAt >= 0) return { tier: 3, range: [1 + nameAt, 1 + nameAt + lower.length] };
  if (lower.length >= 2) {
    if (command.keywords?.some((keyword) => keyword.toLowerCase().includes(lower))) return { tier: 4 };
    if (command.summary.toLowerCase().includes(lower)) return { tier: 5 };
  }
  return null;
}

/** What the bar shows for a line: the suggestions, the grey rest of the best one, and what the argument needs. */
export function barState(line: string, lookup: HandlerLookup): BarState {
  const { name, arg, named } = parseLine(line);
  const spec = named || isStepShorthand(name) ? findCommand(name) : null;

  if (!spec || (!named && !isStepShorthand(name))) {
    // the name is being typed: commands usable here first, grouped context-first when empty
    const lower = name.toLowerCase();
    const ranked = COMMANDS.flatMap((command, index) => {
      const hit = commandMatch(command, name, lower);
      return hit ? [{ command, index, tier: hit.tier, range: hit.range }] : [];
    });
    if (!name) {
      ranked.sort(
        (a, b) =>
          CONTEXT_GROUP_ORDER.indexOf(a.command.group) - CONTEXT_GROUP_ORDER.indexOf(b.command.group) ||
          a.index - b.index,
      );
    } else {
      ranked.sort(
        (a, b) =>
          a.tier - b.tier ||
          (a.tier <= 2 ? a.command.name.length - b.command.name.length : 0) ||
          CONTEXT_GROUP_ORDER.indexOf(a.command.group) - CONTEXT_GROUP_ORDER.indexOf(b.command.group) ||
          a.index - b.index,
      );
    }
    const here = ranked.filter((entry) => lookup(entry.command.name));
    // elsewhere only once something is typed, and capped so local commands stay prominent
    const away = name.length >= 2 ? ranked.filter((entry) => !lookup(entry.command.name)).slice(0, here.length ? 2 : 4) : [];
    const items: Suggestion[] = [...here, ...away]
      .slice(0, name ? SUGGESTIONS : COMMANDS.length)
      .map((entry) => ({
        line: `/${entry.command.name}${entry.command.arg ? ' ' : ''}`,
        label: `/${entry.command.name}`,
        argLabel: argSignature(entry.command),
        aliases: entry.command.aliases,
        note: entry.command.summary,
        matchRange: entry.range,
        group: entry.command.group,
        elsewhere: away.includes(entry) ? GROUP_PLACE[entry.command.group] : undefined,
      }));
    const best = here[0]?.command;
    const ghost = best && best.name.startsWith(lower) && name ? best.name.slice(lower.length) : '';
    const typed = findCommand(name);
    const typedHandler = typed ? lookup(typed.name) : undefined;
    const problem = !name
      ? null
      : typed && !typedHandler
        ? `/${typed.name} works ${GROUP_PLACE[typed.group]}`
        : !ranked.length
          ? `there is no /${name}`
          : null;
    const preview = !problem && typedHandler ? typedHandler.preview?.('') ?? null : null;
    return { mode: 'commands', spec: typed, items, ghost, hint: null, detail: null, preview, problem };
  }

  const handler = lookup(spec.name);
  if (!handler) {
    return {
      mode: 'argument',
      spec,
      items: [],
      ghost: '',
      hint: null,
      detail: null,
      preview: null,
      problem: `/${spec.name} works ${GROUP_PLACE[spec.group]}`,
    };
  }

  // the argument: a step/screen/candidate token alone (/30, /13a, /s5, /c14) is the argument of /step
  const shorthand = isStepShorthand(name) && spec.name === 'step';
  const value = shorthand ? name : arg;
  const head = shorthand ? '/step ' : `/${name} `;
  const choices = choicesOf(spec, handler);
  const take = spec.arg;
  const current = handler.current?.() ?? null;
  const defaultValue = handler.defaultValue?.();
  let items: Suggestion[] = [];
  let ghost = '';
  let hint: string | null = null;
  if (take) {
    if (take.kind === 'choice' || (take.kind === 'steps' && take.choices) || choices.length) {
      const lower = value.toLowerCase();
      const visibleChoices = choices.filter((choice) => value || choice.suggest !== false);
      const prefixMatches = visibleChoices.filter((choice) => choice.value.toLowerCase().startsWith(lower));
      const substringMatches = lower
        ? visibleChoices.filter(
            (choice) => !choice.value.toLowerCase().startsWith(lower) && choice.value.toLowerCase().includes(lower),
          )
        : [];
      const fitting = [...prefixMatches, ...substringMatches];
      items = fitting.slice(0, SUGGESTIONS).map((choice) => {
        const matchAt = lower ? choice.value.toLowerCase().indexOf(lower) : -1;
        const isCurrent = current !== null && choice.value === current;
        return {
          line: `${head}${choice.value}`,
          label: choice.value,
          note: choice.note ?? '',
          current: isCurrent,
          matchRange: matchAt >= 0 ? [matchAt, matchAt + lower.length] : undefined,
        };
      });
      ghost = value && line.endsWith(value) && prefixMatches[0] ? prefixMatches[0].value.slice(value.length) : '';
    }
    if (take.kind === 'number') hint = numberHint(take);
    else if (take.kind !== 'choice') hint = take.label;
    if (take.optional && !value && take.kind !== 'text') hint = hint ? `${hint}; or nothing` : null;
    if (current !== null && take.kind !== 'choice') hint = `${hint ?? take.label}; now ${current}`;
    if (defaultValue !== undefined) hint = `${hint ?? take.label}; default ${defaultValue}`;
  }
  const options = choices.map((choice) => choice.value);
  const taken = take?.kind === 'choice' || take?.kind === 'steps' ? matchChoice(value, options) ?? value : value;
  const problem = shorthand && arg ? `/${name} takes nothing after it` : argProblem(spec, value, options) ?? handler.check?.(taken) ?? null;
  const detail = !problem ? handler.describe?.(taken) ?? null : null;
  const preview = !problem ? handler.preview?.(taken) ?? null : null;
  return { mode: 'argument', spec, items, ghost, hint, detail, preview, problem };
}

/** The keyboard shortcuts, for /keys. */
export const KEYS: ReadonlyArray<[string, string]> = [
  ['/', 'the command bar'],
  ['a, r, u', 'accept, reject, or reset the active step'],
  ['x, shift+x', 'select the active step, or a range'],
  ['← →', 'the step before or after'],
  ['p', 'play the video from the active step'],
  ['shift+F10', 'a menu of every action on the active step'],
  ['space', 'play or pause the video'],
  [', .', 'a frame back or forward'],
  ['k', 'add a step at this moment of the video'],
  ['⌘Z / ctrl+Z', 'undo the last change in the pathway'],
  ['esc', 'clear the selection, or close'],
];
