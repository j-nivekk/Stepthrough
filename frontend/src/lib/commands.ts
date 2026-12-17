// The command bar's language (components/CommandBar.tsx). Every command is a sentence of the same shape:
//
//   /verb [object] [which one, or what]        /delete run 2     /export steps accepted     /set zoom 80
//
// A few verbs are shared by every object (VERBS), and the object is named as it is on the page. The object may be left
// out where the verb has one usual object (/accept 3-7 is about steps), and "which one" may be left out for the one
// that is open, selected or active. This file is the list of verbs and commands, and the pure work of reading and
// completing what is typed. What a command does is given by the part of the page it belongs to, while that part is shown
// (lib/commandRegistry.tsx): so the bar offers only what can be done where one is.

export type CommandGroup = 'everywhere' | 'analysis' | 'parameters' | 'playback' | 'steps' | 'pathway';

/** Order of groups when several commands fit: most specific to the current view first. */
export const CONTEXT_GROUP_ORDER: readonly CommandGroup[] = [
  'pathway',
  'steps',
  'playback',
  'analysis',
  'parameters',
  'everywhere',
];

/** Where the commands of a group can be used, for a command typed elsewhere ("/set zoom works in the pathway"). */
export const GROUP_PLACE: Record<CommandGroup, string> = {
  everywhere: 'in an open project',
  analysis: 'on the analysis page, with a video selected',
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
  /** For numbers: the unit after them, the bounds, and how far ← and → move it in /set. */
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  /** A number that may also be "fit". */
  fit?: boolean;
  /** May be left out (the command then does its plain thing: toggle, the active step, defaults of the project). */
  optional?: boolean;
}

export type VerbGroup = 'go' | 'review' | 'work' | 'watch' | 'adjust';

export interface VerbSpec {
  name: string;
  /** Other words for the same verb (/go for /open, /rm for /delete). */
  aliases?: readonly string[];
  group: VerbGroup;
  summary: string;
}

/** The sections of the list that `/` opens. */
export const VERB_GROUPS: ReadonlyArray<[VerbGroup, string]> = [
  ['review', 'review'],
  ['go', 'go to'],
  ['watch', 'the video'],
  ['work', 'make, change and take out'],
  ['adjust', 'settings and help'],
];

/** Every verb: the first word of every command. A new operation should find its verb here before it adds one. */
export const VERBS: readonly VerbSpec[] = [
  // review
  { name: 'accept', group: 'review', summary: 'accept steps' },
  { name: 'reject', group: 'review', summary: 'reject steps' },
  { name: 'reset', group: 'review', summary: 'steps back to undecided, or parameters to their defaults' },
  { name: 'select', group: 'review', summary: 'select steps or runs' },
  { name: 'find', aliases: ['search'], group: 'review', summary: 'steps with this text on the screen' },
  { name: 'filter', group: 'review', summary: 'which steps or runs show' },
  { name: 'note', aliases: ['annotate'], group: 'review', summary: 'annotate a step' },
  { name: 'tag', group: 'review', summary: 'add a tag to steps' },
  { name: 'untag', group: 'review', summary: 'remove a tag from steps' },
  { name: 'popup', group: 'review', summary: 'a pop-up, or not' },
  { name: 'stack', group: 'review', summary: 'the same screen as an earlier step' },
  { name: 'unstack', group: 'review', summary: 'a screen of its own' },
  { name: 'show', group: 'review', summary: 'a step in the other view, or hidden labels' },
  { name: 'hide', group: 'review', summary: 'steps with a label, such as scroll' },
  { name: 'edit', group: 'review', summary: 'the steps of a box, or a phase' },
  { name: 'return', group: 'review', summary: 'where the walkthrough goes back to after a box' },
  { name: 'carry', group: 'review', summary: 'bring the review of the left run over to the right one' },
  // go to
  { name: 'open', aliases: ['go', 'goto', 'o'], group: 'go', summary: 'a project, video, run, step or part of the page' },
  { name: 'next', group: 'go', summary: 'the next step, screen, run, video or undecided step' },
  { name: 'previous', aliases: ['prev', 'back'], group: 'go', summary: 'the step, screen, run or video before' },
  { name: 'close', group: 'go', summary: 'close the video preview or the comparison' },
  // the video
  { name: 'play', group: 'watch', summary: 'play the video, or play it from a step' },
  { name: 'pause', group: 'watch', summary: 'pause the video' },
  { name: 'seek', group: 'watch', summary: 'go to a moment of the video' },
  // make, change and take out
  { name: 'analyse', aliases: ['analyze'], group: 'work', summary: 'run analysis on a video' },
  { name: 'stop', aliases: ['cancel', 'abort'], group: 'work', summary: 'stop a run, or reading text' },
  { name: 'read', group: 'work', summary: 'read the text on the screens' },
  { name: 'compare', group: 'work', summary: 'compare the runs of a video' },
  { name: 'new', aliases: ['add', 'create'], group: 'work', summary: 'a project, dimension, tag, phase, or a step at this moment' },
  { name: 'import', group: 'work', summary: 'add videos, a codebook or a project file' },
  { name: 'export', aliases: ['write'], group: 'work', summary: 'steps, codebook, template, pathway, runs or a project' },
  { name: 'share', group: 'work', summary: 'share a project, or see who is in it' },
  { name: 'join', group: 'work', summary: 'join a shared project with a pairing code' },
  { name: 'rename', group: 'work', summary: 'a step, phase, run, video or project' },
  { name: 'duplicate', aliases: ['copyrun'], group: 'work', summary: 'a run, with its review' },
  { name: 'delete', aliases: ['rm', 'del', 'remove'], group: 'work', summary: 'a phase, run, video or project' },
  { name: 'undo', group: 'work', summary: 'undo the last change in the pathway' },
  // settings and help
  { name: 'set', group: 'adjust', summary: 'any parameter or view setting' },
  { name: 'save', group: 'adjust', summary: 'save the parameters as a preset' },
  { name: 'copy', group: 'adjust', summary: 'copy the preset text' },
  { name: 'load', group: 'adjust', summary: 'load preset text' },
  { name: 'logout', group: 'adjust', summary: 'log out' },
  { name: 'help', group: 'adjust', summary: 'every command here, or the keyboard shortcuts' },
];

export interface CommandSpec {
  /** Its own key; what it does is looked up under `does`, or this. */
  id: string;
  verb: string;
  /** The object, as the page calls it. Left out: the verb's usual object. */
  object?: string;
  /** Other words for the object (min for minimum time). A plural and its singular are always the same word. */
  also?: readonly string[];
  /** Short forms of the whole command, typed exactly as they are (/a, /gg, /G). */
  short?: readonly string[];
  /** What this was called up to 1.5.6: typed, it turns into the command's new name. */
  former?: readonly string[];
  /** What follows may be typed straight after the verb, without the object (/open parameters, /export accepted). */
  bare?: boolean;
  /** The handler that does it, when it is not the one of its own id. */
  does?: string;
  /** Always done with this argument (/next run is "run" with "next"). */
  fixed?: string;
  group: CommandGroup;
  /** Where this command works when it spans more than one group ("in the steps or pathway of a finished run"). */
  place?: string;
  /** What a command without an object acts on, shown first when its verb also has objects ("steps", "step"). */
  plain?: string;
  /** Optional leading preposition(s) accepted before the argument ("to", "onto", "on"). */
  lead?: readonly string[];
  /** A few words on what it does. */
  summary: string;
  /** Extra search terms that surface this command (e.g. "ocr", "stack"). */
  keywords?: readonly string[];
  arg?: ArgSpec;
}

const ON_OFF = ['on', 'off'] as const;
const STEP_LABELS = ['opening', 'scroll', 'dwell', 'navigation', 'modal', 'modal closed', 'feed swap', 'update'] as const;
const onOff = (): ArgSpec => ({ label: 'on or off', kind: 'choice', choices: ON_OFF, optional: true });
const oneOf = (label: string, ...choices: string[]): ArgSpec => ({ label, kind: 'choice', choices });

/** Every command, in the order the bar lists them when nothing narrows them down. */
export const COMMANDS: readonly CommandSpec[] = [
  // ── open ──
  { id: 'step', verb: 'open', object: 'step', bare: true, former: ['step', 'firststep', 'laststep'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'a step or screen (or type its number alone)', arg: { label: 'number, s#, c#, first, last…', kind: 'steps', choices: ['next', 'previous', 'first', 'last', 'pending'] } },
  { id: 'steps', verb: 'open', object: 'steps', former: ['steps'], group: 'pathway', summary: 'the steps of this run' },
  { id: 'pathway', verb: 'open', object: 'pathway', former: ['pathway'], group: 'steps', summary: 'the pathway of this run' },
  { id: 'phases', verb: 'open', object: 'phases', former: ['phases'], group: 'pathway', place: 'in a pathway with accepted steps', summary: 'the list of phases' },
  { id: 'scores', verb: 'open', object: 'step details', also: ['scores'], group: 'steps', place: 'in the steps of a finished run', summary: 'the details and detection scores of the active step' },
  { id: 'run', verb: 'open', object: 'run', former: ['run'], group: 'analysis', place: 'with a run of the video', summary: 'a run of the video', arg: { label: 'number or name', kind: 'choice', choices: ['next', 'previous'] } },
  { id: 'details', verb: 'open', object: 'task details', also: ['details'], group: 'analysis', place: 'with a run of the video', summary: 'the details of a run in the tasks list', arg: { label: 'run', kind: 'choice', optional: true } },
  { id: 'video', verb: 'open', object: 'video', former: ['video'], group: 'analysis', summary: 'a video of the project', arg: { label: 'name', kind: 'choice' } },
  { id: 'preview', verb: 'open', object: 'preview', former: ['preview'], group: 'analysis', summary: 'the video preview', arg: { label: 'video name', kind: 'choice', optional: true } },
  { id: 'goto', verb: 'open', object: 'section', bare: true, group: 'analysis', place: 'on the analysis page', summary: 'a section of the analysis page', arg: { label: 'section', kind: 'choice', choices: ['videos', 'parameters', 'tasks'] } },
  { id: 'fold', verb: 'open', object: 'review', former: ['fold', 'review'], group: 'analysis', place: 'with a finished run open', summary: 'review mode', keywords: ['hide', 'setup', 'layout'] },
  { id: 'unfold', verb: 'open', object: 'workspace', former: ['unfold', 'workspace'], group: 'analysis', place: 'with a finished run open', summary: 'workspace mode', keywords: ['show', 'setup', 'layout'] },
  { id: 'areas', verb: 'open', object: 'ignore areas', also: ['areas'], group: 'parameters', summary: 'draw the areas to ignore', keywords: ['draw', 'mask'] },
  { id: 'project', verb: 'open', object: 'project', former: ['project'], group: 'everywhere', place: 'once there is a project', summary: 'a project', arg: { label: 'name', kind: 'choice' } },
  { id: 'codingscheme', verb: 'open', object: 'coding scheme', also: ['scheme'], group: 'everywhere', place: 'in an open project', summary: 'the coding scheme of this project', keywords: ['tags', 'dimensions', 'coding'] },
  { id: 'projects', verb: 'open', object: 'projects', former: ['projects'], group: 'everywhere', summary: 'the list of projects' },
  { id: 'import', verb: 'open', object: 'import', group: 'everywhere', summary: 'the import page' },
  { id: 'analysis', verb: 'open', object: 'analysis', former: ['analysis'], group: 'everywhere', place: 'in an open project with videos', summary: 'the analysis page' },
  { id: 'settings', verb: 'open', object: 'settings', former: ['settings'], group: 'everywhere', summary: 'the settings panel' },
  { id: 'about', verb: 'open', object: 'about', former: ['about'], group: 'everywhere', summary: 'the about panel' },
  { id: 'account', verb: 'open', object: 'account', group: 'everywhere', place: 'when signed in', summary: 'your account' },
  { id: 'users', verb: 'open', object: 'admin panel', also: ['users', 'admin'], group: 'everywhere', place: 'for admins', summary: 'accounts and server settings' },
  { id: 'guide', verb: 'open', object: 'guide', former: ['tutorial'], group: 'everywhere', summary: 'a guide', keywords: ['tutorial', 'how it works'], arg: oneOf('guide', 'how it works', 'pathways', "what's new") },
  { id: 'top', verb: 'open', object: 'top', short: ['gg'], former: ['top'], group: 'everywhere', summary: 'the top of the page', keywords: ['scroll'] },
  { id: 'end', verb: 'open', object: 'bottom', also: ['end'], short: ['G'], former: ['end'], group: 'everywhere', summary: 'the bottom of the page', keywords: ['scroll'] },
  // ── next, previous, close ──
  { id: 'nextstep', verb: 'next', plain: 'step', former: ['nextstep'], short: ['n'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'the next step or screen' },
  { id: 'pending', verb: 'next', object: 'pending', also: ['undecided'], former: ['pending'], group: 'steps', summary: 'the next step not yet decided' },
  { id: 'nextrun', does: 'run', fixed: 'next', verb: 'next', object: 'run', group: 'analysis', place: 'with a run of the video', summary: 'the next run in the list' },
  { id: 'nextvideo', verb: 'next', object: 'video', group: 'analysis', summary: 'the next video in the list' },
  { id: 'prevstep', verb: 'previous', plain: 'step', former: ['prevstep'], short: ['N'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'the step or screen before' },
  { id: 'prevrun', does: 'run', fixed: 'previous', verb: 'previous', object: 'run', group: 'analysis', place: 'with a run of the video', summary: 'the run before in the list' },
  { id: 'prevvideo', verb: 'previous', object: 'video', group: 'analysis', summary: 'the video before in the list' },
  { id: 'closepreview', verb: 'close', object: 'preview', short: ['q'], former: ['closepreview'], group: 'playback', summary: 'the video preview', keywords: ['hide', 'video'] },
  { id: 'closecomparison', verb: 'close', object: 'comparison', group: 'analysis', place: 'while comparing runs', summary: 'the comparison of runs' },
  // ── review ──
  { id: 'accept', verb: 'accept', short: ['a'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'accept steps', arg: { label: 'steps, all, shown, pending…', kind: 'steps', choices: ['all', 'shown', 'pending', 'rejected', 'selected'], optional: true } },
  { id: 'reject', verb: 'reject', short: ['r'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'reject steps', arg: { label: 'steps, all, shown, pending…', kind: 'steps', choices: ['all', 'shown', 'pending', 'accepted', 'selected'], optional: true } },
  { id: 'reset', verb: 'reset', plain: 'steps', short: ['u'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'steps back to undecided', arg: { label: 'steps, all, shown, accepted…', kind: 'steps', choices: ['all', 'shown', 'accepted', 'rejected', 'selected'], optional: true } },
  { id: 'defaults', verb: 'reset', object: 'parameters', former: ['defaults'], group: 'parameters', summary: 'parameters back to their defaults', keywords: ['defaults', 'preset', 'factory'], arg: { ...oneOf('project, universal or factory', 'project', 'universal', 'factory'), optional: true } },
  { id: 'select', verb: 'select', plain: 'steps', short: ['x'], group: 'steps', summary: 'select steps', arg: { label: 'steps, all, none, invert, pending…', kind: 'steps', choices: ['all', 'none', 'invert', 'pending', 'accepted', 'rejected'], optional: true } },
  { id: 'selectruns', verb: 'select', object: 'runs', also: ['tasks'], group: 'analysis', place: 'on the analysis page, once there is a run', summary: 'select runs in the tasks list', arg: { label: 'run numbers, all or none', kind: 'text' } },
  { id: 'find', verb: 'find', group: 'steps', place: 'in the steps, once text is read', summary: 'steps with this text on the screen', keywords: ['search', 'ocr', 'text'], arg: { label: 'text', kind: 'text', optional: true } },
  { id: 'filter', verb: 'filter', object: 'steps', bare: true, group: 'steps', summary: 'which steps show', arg: oneOf('filter', 'all', 'pending', 'accepted', 'rejected') },
  { id: 'tasks', verb: 'filter', object: 'runs', also: ['tasks'], bare: true, former: ['tasks'], group: 'analysis', place: 'on the analysis page', summary: 'which runs show in the tasks list', arg: oneOf('filter', 'all', 'active', 'completed', 'failed') },
  { id: 'note', verb: 'note', group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'annotate the active step', arg: { label: 'text', kind: 'text' } },
  { id: 'tag', verb: 'tag', group: 'steps', place: 'in the steps of a finished run', summary: 'add a tag to the active or selected steps', keywords: ['coding', 'dimension'], arg: { label: 'tag', kind: 'text', optional: true } },
  { id: 'untag', verb: 'untag', group: 'steps', place: 'in the steps of a finished run', summary: 'remove a tag from the active or selected steps', keywords: ['coding', 'dimension'], arg: { label: 'tag', kind: 'text' } },
  { id: 'popup', verb: 'popup', group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'the active or selected steps as a pop-up', keywords: ['modal', 'overlay', 'dialog'], arg: onOff() },
  { id: 'same', verb: 'stack', lead: ['onto', 'on'], former: ['same'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'the active step with an earlier one, or auto', keywords: ['screen', 'automatic', 'onto'], arg: { label: 'step, screen or auto', kind: 'steps', choices: ['auto'] } },
  { id: 'newscreen', verb: 'unstack', former: ['newscreen'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'the active step as a screen of its own', keywords: ['new screen'], arg: { ...oneOf('all or visits', 'all', 'visits'), optional: true } },
  { id: 'showsteps', verb: 'show', object: 'in steps', group: 'pathway', place: 'in a pathway with accepted steps', summary: 'the selected box or step in the steps' },
  { id: 'showpathway', verb: 'show', object: 'in pathway', group: 'steps', place: 'with an accepted step active, in the steps', summary: 'the active step in the pathway' },
  { id: 'showlabel', verb: 'show', object: 'label', bare: true, group: 'steps', place: 'in the steps, when the run has labels', summary: 'steps with a label hidden before', arg: oneOf('label', ...STEP_LABELS, 'all') },
  { id: 'hidelabel', verb: 'hide', object: 'label', bare: true, group: 'steps', place: 'in the steps, when the run has labels', summary: 'steps with a label, such as scroll', arg: oneOf('label', ...STEP_LABELS) },
  { id: 'editsteps', verb: 'edit', object: 'steps', group: 'pathway', place: 'in a pathway with accepted steps', summary: 'the steps of the selected box' },
  { id: 'editphase', verb: 'edit', object: 'phase', group: 'pathway', place: 'in a pathway with accepted steps', summary: 'a phase in the pathway', arg: { label: 'phase', kind: 'choice', optional: true } },
  { id: 'returnto', verb: 'return', lead: ['to'], group: 'pathway', place: 'in a pathway with accepted steps', summary: 'where the walkthrough goes back to after the selected box', arg: { label: 'screen, or none', kind: 'steps', choices: ['none'] } },
  { id: 'carryover', verb: 'carry', object: 'over', group: 'analysis', place: 'while comparing two runs with review to carry over', summary: 'bring the review of the left run over to the right one' },
  // ── the video ──
  { id: 'play', verb: 'play', plain: 'video', group: 'playback', summary: 'the video' },
  { id: 'playfrom', verb: 'play', object: 'step', short: ['p'], former: ['playfrom'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'the video from the active step, or from another', keywords: ['from'], arg: { label: 'step', kind: 'steps', optional: true } },
  { id: 'pause', verb: 'pause', group: 'playback', summary: 'the video' },
  { id: 'seek', verb: 'seek', plain: 'time', group: 'playback', summary: 'to a moment', arg: { label: 'time, as 1:23 or 83.5', kind: 'time' } },
  { id: 'frame', verb: 'seek', object: 'frame', former: ['frame'], group: 'playback', summary: 'some frames forward or back', arg: { label: '+n or -n', kind: 'frames', optional: true } },
  // ── make, change and take out ──
  { id: 'analyse', verb: 'analyse', group: 'analysis', summary: 'run analysis on the selected video', keywords: ['run analysis', 'start', 'detect'] },
  { id: 'stoprun', verb: 'stop', object: 'run', group: 'analysis', place: 'while a run is going', summary: 'a run that is going', arg: { label: 'run', kind: 'choice', optional: true } },
  { id: 'stopreading', verb: 'stop', object: 'reading', also: ['text', 'ocr'], group: 'steps', place: 'while the text of a run is being read', summary: 'reading the text of this run' },
  { id: 'readtext', verb: 'read', object: 'text', former: ['readtext'], group: 'steps', summary: 'the text of this run (asks first)', keywords: ['ocr'] },
  { id: 'compare', verb: 'compare', object: 'runs', group: 'analysis', place: 'with two finished runs of a video', summary: 'two runs of the video side by side' },
  { id: 'newproject', verb: 'new', object: 'project', group: 'everywhere', summary: 'a project', arg: { label: 'name', kind: 'text', optional: true } },
  { id: 'newdimension', verb: 'new', object: 'dimension', group: 'everywhere', place: 'in an open project', summary: 'a dimension in the coding scheme', keywords: ['coding', 'scheme'], arg: { label: 'name', kind: 'text' } },
  { id: 'newtag', verb: 'new', object: 'tag', group: 'everywhere', place: 'in an open project', summary: 'a tag in a dimension of the coding scheme', keywords: ['coding', 'scheme'], arg: { label: '‹dimension›: ‹name›', kind: 'text' } },
  { id: 'newphase', verb: 'new', object: 'phase', group: 'pathway', place: 'in a pathway with accepted steps', summary: 'a phase from the selected boxes or steps', arg: { label: 'name', kind: 'text', optional: true } },
  { id: 'mark', verb: 'new', object: 'step', former: ['mark'], group: 'playback', summary: 'a step at this moment of the video', keywords: ['mark', 'manual'] },
  { id: 'importvideos', verb: 'import', object: 'videos', group: 'everywhere', summary: 'choose videos to add to this project', keywords: ['upload', 'recording'] },
  { id: 'importcodebook', verb: 'import', object: 'codebook', also: ['coding scheme'], group: 'everywhere', place: 'in an open project', summary: 'dimensions and tags from a CSV', keywords: ['csv', 'dimensions', 'tags'] },
  { id: 'importproject', verb: 'import', object: 'project', group: 'everywhere', summary: 'choose a project file', keywords: ['upload', 'zip'] },
  { id: 'export', verb: 'export', object: 'steps', bare: true, short: ['w'], former: ['exportrun'], group: 'analysis', place: 'with a finished run open', summary: 'the steps of this run as a ZIP', keywords: ['zip'], arg: oneOf('accepted, all or choose', 'accepted', 'all', 'choose') },
  { id: 'exportcodebook', verb: 'export', object: 'codebook', also: ['coding scheme'], group: 'everywhere', place: 'in an open project with dimensions', summary: 'the coding scheme as a CSV', keywords: ['csv', 'dimensions', 'tags'] },
  { id: 'exporttemplate', verb: 'export', object: 'template', also: ['codebook template'], group: 'everywhere', summary: 'a CSV codebook template', keywords: ['csv', 'codebook', 'coding scheme', 'dimensions', 'tags'] },
  { id: 'download', verb: 'export', object: 'pathway', also: ['figure'], bare: true, former: ['exportfigure', 'download'], group: 'pathway', place: 'in a finished run (png and svg in the pathway)', summary: 'the pathway figure or tables', keywords: ['svg', 'png', 'csv', 'tables', 'image'], arg: oneOf('png, svg or csv', 'png', 'svg', 'csv') },
  { id: 'exportruns', verb: 'export', object: 'runs', also: ['tasks'], former: ['exportruns'], group: 'analysis', place: 'with a finished run of the video', summary: 'several finished runs as ZIPs', arg: oneOf('selected, video or completed', 'selected', 'video', 'completed') },
  { id: 'exportproject', verb: 'export', object: 'project', former: ['exportproject'], group: 'everywhere', place: 'once there is a project', summary: 'a project file with its videos and runs', arg: { label: 'project name', kind: 'choice', optional: true } },
  { id: 'shareproject', verb: 'share', object: 'project', group: 'everywhere', place: 'on a server with logins, once there is a project to share', summary: 'share a project, or see who is in it', keywords: ['invite', 'code', 'pairing', 'members', 'people'], arg: { label: 'project name', kind: 'choice', optional: true } },
  { id: 'joinproject', verb: 'join', lead: ['project'], group: 'everywhere', place: 'on a server with logins', summary: 'join a shared project with a pairing code', keywords: ['project', 'code', 'pairing', 'invite', 'share'], arg: { label: 'pairing code', kind: 'text', optional: true } },
  { id: 'title', verb: 'rename', object: 'step', also: ['screen'], former: ['title'], group: 'steps', place: 'in the steps or pathway of a finished run', summary: 'title the active step', keywords: ['title'], arg: { label: 'title', kind: 'text' } },
  { id: 'renamephase', verb: 'rename', object: 'phase', group: 'pathway', place: 'in a pathway with accepted steps', summary: 'a phase in the pathway', arg: { label: '‹phase› to ‹name›', kind: 'text' } },
  { id: 'renamerun', verb: 'rename', object: 'run', group: 'analysis', place: 'with a run of the video', summary: 'the open run', arg: { label: 'name, or ‹run› to ‹name›', kind: 'text' } },
  { id: 'renamevideo', verb: 'rename', object: 'video', group: 'analysis', summary: 'the selected video', arg: { label: 'name, or ‹video› to ‹name›', kind: 'text' } },
  { id: 'renameproject', verb: 'rename', object: 'project', group: 'everywhere', place: 'once there is a project', summary: 'this project', arg: { label: 'name, or ‹project› to ‹name›', kind: 'text' } },
  { id: 'duplicaterun', verb: 'duplicate', object: 'run', group: 'analysis', place: 'with a finished run of the video', summary: 'a run, with its review', arg: { label: 'run', kind: 'choice', optional: true } },
  { id: 'deletephase', verb: 'delete', object: 'phase', group: 'pathway', place: 'in a pathway with accepted steps', summary: 'a phase of the pathway', arg: { label: 'phase', kind: 'choice', optional: true } },
  { id: 'deleterun', verb: 'delete', object: 'run', also: ['task'], former: ['deleterun', 'rmrun', 'deleteruns', 'rmruns'], group: 'analysis', place: 'with a run of the video', summary: 'a run, the selected runs, or all runs of the video', arg: { label: 'run, selected or all', kind: 'choice', choices: ['selected', 'all'], optional: true } },
  { id: 'deletevideo', verb: 'delete', object: 'video', also: ['recording'], group: 'analysis', summary: 'a video and its runs', arg: { label: 'video name', kind: 'choice', optional: true } },
  { id: 'deleteproject', verb: 'delete', object: 'project', former: ['deleteproject', 'rmproject'], group: 'everywhere', place: 'once there is a project', summary: 'a project and its videos and runs', arg: { label: 'project name', kind: 'choice', optional: true } },
  { id: 'undo', verb: 'undo', group: 'pathway', summary: 'the last pathway change', keywords: ['revert'] },
  // ── set: the view ──
  { id: 'view', verb: 'set', object: 'view', former: ['view'], group: 'steps', summary: 'how the steps are laid out', keywords: ['layout'], arg: oneOf('layout', 'grid', 'list', 'gallery') },
  { id: 'size', verb: 'set', object: 'step size', also: ['size'], former: ['size'], group: 'steps', summary: 'size of the step images', arg: { label: 'pixels or fit', kind: 'number', unit: 'px', min: 120, max: 420, step: 20, fit: true } },
  { id: 'zoom', verb: 'set', object: 'zoom', former: ['zoom'], group: 'pathway', place: 'in a pathway with accepted steps', summary: 'size of the figure', arg: { label: 'percent or fit', kind: 'number', unit: '%', min: 25, max: 150, step: 10, fit: true } },
  { id: 'boxes', verb: 'set', object: 'boxes', former: ['boxes'], group: 'pathway', place: 'in a pathway with accepted steps', summary: 'what a box stands for', arg: oneOf('screens or steps', 'screens', 'steps') },
  { id: 'notes', verb: 'set', object: 'notes', former: ['notes'], group: 'pathway', place: 'in a pathway with accepted steps', summary: 'where notes go', arg: oneOf('under, key or off', 'under', 'key', 'off') },
  { id: 'pathwaytags', verb: 'set', object: 'tags', group: 'pathway', place: 'in a pathway with tagged steps', summary: 'tags under the screens', keywords: ['coding', 'dimension', 'shorthand'], arg: oneOf('shorthand, only or off', 'shorthand', 'only', 'off') },
  { id: 'detours', verb: 'set', object: 'detours', former: ['detours'], group: 'pathway', place: 'in a pathway with optional detours', summary: 'optional detours', arg: oneOf('counted or out', 'counted', 'out') },
  { id: 'times', verb: 'set', object: 'times', former: ['times'], group: 'pathway', place: 'in a pathway with accepted steps', summary: 'the time of each visit', arg: onOff() },
  { id: 'legend', verb: 'set', object: 'legend', former: ['legend'], group: 'pathway', place: 'in a pathway with accepted steps', summary: 'title and legend', arg: onOff() },
  { id: 'row', verb: 'set', object: 'row', group: 'pathway', place: 'in a pathway with accepted steps', summary: 'where the selected box goes', arg: oneOf('automatic, beside or below', 'automatic', 'beside', 'below') },
  { id: 'speed', verb: 'set', object: 'speed', former: ['speed'], group: 'playback', summary: 'playback speed', arg: oneOf('speed', '0.5', '1', '1.5', '2') },
  { id: 'player', verb: 'set', object: 'video size', also: ['player'], former: ['player'], group: 'playback', summary: 'size of the video', arg: oneOf('size', 'small', 'medium', 'large') },
  // ── set: the parameters, as the panel names them ──
  { id: 'type', verb: 'set', object: 'recording type', also: ['type'], former: ['type'], group: 'parameters', summary: 'phone or tablet, or computer', arg: oneOf('type', 'phone', 'computer') },
  { id: 'min', verb: 'set', object: 'minimum time', also: ['minimum time on screen', 'min'], former: ['min'], group: 'parameters', summary: 'how long a screen must stay still', arg: { label: 'milliseconds', kind: 'number', unit: 'ms', min: 100, max: 10_000, step: 50 } },
  { id: 'change', verb: 'set', object: 'smallest change', also: ['change'], former: ['change'], group: 'parameters', summary: 'how much of the screen must change', arg: { label: 'percent', kind: 'number', unit: '%', min: 0.01, max: 25, step: 0.05 } },
  { id: 'statusbar', verb: 'set', object: 'status bar', also: ['phone status bar', 'statusbar'], former: ['statusbar'], group: 'parameters', place: 'for phone recordings, on the analysis page', summary: 'the phone status bar', arg: oneOf('include or ignore', 'include', 'ignore') },
  { id: 'scrolling', verb: 'set', object: 'scrolling', former: ['scrolling'], group: 'parameters', summary: 'each stop, or merge stops', arg: oneOf('each or merge', 'each', 'merge') },
  { id: 'typing', verb: 'set', object: 'group typing', also: ['typing'], former: ['typing'], group: 'parameters', summary: 'a burst of typing as one step', arg: onOff() },
  { id: 'opening', verb: 'set', object: 'opening screen', also: ['opening'], former: ['opening'], group: 'parameters', summary: 'the first screen as step 0', arg: onOff() },
  { id: 'text', verb: 'set', object: 'read text', also: ['text', 'ocr'], former: ['text'], group: 'parameters', summary: 'read text after an analysis (asks first)', keywords: ['ocr'], arg: onOff() },
  { id: 'threshold', verb: 'set', object: 'pixel threshold', also: ['threshold'], former: ['threshold'], group: 'parameters', summary: 'advanced', arg: { label: '× noise', kind: 'number', unit: '× noise', min: 1, max: 20, step: 1 } },
  { id: 'rate', verb: 'set', object: 'analysis rate', also: ['rate'], former: ['rate'], group: 'parameters', summary: 'advanced', arg: { label: 'fps', kind: 'number', unit: 'fps', min: 2, max: 30, step: 1 } },
  { id: 'hints', verb: 'set', object: 'hints', former: ['hints'], group: 'parameters', summary: 'the hints beside the parameters', arg: onOff() },
  { id: 'theme', verb: 'set', object: 'theme', former: ['theme', 'darkmode'], group: 'everywhere', summary: 'colour theme', keywords: ['dark', 'light', 'night', 'appearance', 'colour', 'color', 'mode'], arg: { ...oneOf('dark, light or system', 'dark', 'light', 'system'), optional: true } },
  { id: 'backdrop', verb: 'set', object: 'backdrop', former: ['backdrop', 'bg'], group: 'everywhere', summary: 'the start screens’ backdrop', keywords: ['animation', 'ascii', 'background'], arg: { ...oneOf('on, off, random or scene', 'on', 'off', 'random', 'fields', 'cards', 'trails', 'strips', 'scan', 'topo'), optional: true } },
  // ── presets, help ──
  { id: 'preset', verb: 'save', object: 'preset', bare: true, former: ['preset'], group: 'parameters', summary: 'the parameters for this project, or as universal defaults', arg: oneOf('project or universal', 'project', 'universal') },
  { id: 'copypreset', does: 'preset', fixed: 'copy', verb: 'copy', object: 'preset', group: 'parameters', summary: 'the preset text to the clipboard' },
  { id: 'loadpreset', verb: 'load', object: 'preset', group: 'parameters', summary: 'preset text, pasted after it', arg: { label: 'preset text', kind: 'text', optional: true } },
  { id: 'logout', verb: 'logout', group: 'everywhere', place: 'when signed in', summary: 'log out' },
  { id: 'help', verb: 'help', plain: 'commands', short: ['?'], group: 'everywhere', summary: 'every command that can be used here' },
  { id: 'keys', verb: 'help', object: 'keys', former: ['keys', 'map'], group: 'everywhere', summary: 'the keyboard shortcuts' },
];

/** A command's name in full, without the slash: "delete run", "accept", "set zoom". */
export function phraseOf(spec: CommandSpec): string {
  return spec.object ? `${spec.verb} ${spec.object}` : spec.verb;
}

/** The handler that does a command. */
export function handlerKey(spec: CommandSpec): string {
  return spec.does ?? spec.id;
}

/** Where a command can be used, when it is not available here. */
export function placeOf(spec: CommandSpec): string {
  return spec.place ?? GROUP_PLACE[spec.group];
}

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
  choices?: () => CommandChoice[];
  /** The value now, shown while the argument is typed and put in with Tab. */
  current?: () => string | null;
  /** The value restored by resetting this control. */
  defaultValue?: () => string;
  /** Why this argument will not do, before Enter. */
  check?: (arg: string) => string | null;
  /** What this argument will touch ("steps 3 to 7, 5 steps"); with no argument, what the command does by itself. */
  describe?: (arg: string) => string | null;
  /** Live thumbnail preview of the screen(s) or step(s) this argument will touch. */
  preview?: (arg: string) => CommandPreview | null;
  /** Show it on the page while it is only being chosen. Gives back what undoes that: called before the next one, on
   *  Esc, and before the command runs. Only for what changes nothing that is saved. */
  peek?: (arg: string) => (() => void) | null;
  /** Prompt requiring inline confirmation (Enter / y) before running; null runs immediately. */
  confirm?: (arg: string) => string | null;
}

export interface CommandChoice {
  value: string;
  note?: string;
  /** false: understood when typed, but not listed. */
  suggest?: boolean;
  /** false: picking it fills the bar so the user can keep typing (e.g. a dimension prefix before a tag name). */
  runs?: boolean;
}

export type CommandOutcome = string | void | { problem: string };

/** The handler for a key (handlerKey), where one is now. */
export type HandlerLookup = (key: string) => CommandHandler | undefined;

// ── reading what is typed ──────────────────────────────────────────────────────────────────────────────────────────

/** Whether a typed word is a bare step/screen/candidate jump: /30, /13a, /s5, /c14. */
export function isStepShorthand(name: string): boolean {
  return /^(?:\d+[a-z]*|[sc]\d+)$/i.test(name);
}

const BY_ID = new Map(COMMANDS.map((command) => [command.id, command]));
const BY_SHORT = new Map(COMMANDS.flatMap((command) => (command.short ?? []).map((name) => [name, command] as const)));
const BY_FORMER = new Map(COMMANDS.flatMap((command) => (command.former ?? []).map((name) => [name, command] as const)));
const BY_VERB = new Map(VERBS.flatMap((verb) => [verb.name, ...(verb.aliases ?? [])].map((name) => [name, verb] as const)));

export function commandById(id: string): CommandSpec {
  const found = BY_ID.get(id);
  if (!found) throw new Error(`no command ${id}`);
  return found;
}

/** The commands of a verb. */
export function commandsOf(verb: string): CommandSpec[] {
  return COMMANDS.filter((command) => command.verb === verb);
}

/** "runs" and "run" are the same object, unless both are objects of the verb (/open steps, /open step). */
function otherNumber(word: string): string {
  return word.endsWith('s') ? word.slice(0, -1) : `${word}s`;
}

/** The object a text starts with, and what is left after it. */
function takeObject(specs: readonly CommandSpec[], text: string): { spec: CommandSpec; rest: string } | null {
  const lower = text.toLowerCase();
  let best: { spec: CommandSpec; length: number } | null = null;
  const own = new Set(specs.flatMap((spec) => (spec.object ? [spec.object, ...(spec.also ?? [])] : [])));
  for (const spec of specs) {
    if (!spec.object) continue;
    for (const word of [spec.object, ...(spec.also ?? [])]) {
      const other = otherNumber(word);
      for (const form of own.has(other) ? [word] : [word, other]) {
        if (!lower.startsWith(form) || (lower.length > form.length && !/\s/.test(lower[form.length]))) continue;
        if (!best || form.length > best.length) best = { spec, length: form.length };
      }
    }
  }
  return best ? { spec: best.spec, rest: text.slice(best.length).trim() } : null;
}

/** Whether what follows a single-command verb is the beginning of its object's name, so the list can complete it. */
function startsObject(spec: CommandSpec, text: string): boolean {
  if (!spec.object || !text) return false;
  const lower = text.toLowerCase();
  return [spec.object, ...(spec.also ?? [])].some((word) => {
    const base = word.toLowerCase();
    return base.startsWith(lower) || otherNumber(base).startsWith(lower);
  });
}

export interface ParsedLine {
  verb: VerbSpec | null;
  spec: CommandSpec | null;
  /** What follows the command (its argument). */
  arg: string;
  /** Without a command yet: what is typed of the verb, or of the object after it. */
  query: string;
  /** Whether a space ended the first word, so that the object or the argument is being typed. */
  named: boolean;
  /** The line up to the argument, with the command's full name: "/delete run ". */
  head: string;
  /** An old or short name was typed: the same line with the command's name in full. */
  expanded: string | null;
}

/** Strip an accepted leading preposition followed by whitespace (such as "to " in "/return to s1"). */
function stripLead(spec: CommandSpec, raw: string): string {
  if (!spec.lead?.length) return raw.trim();
  const lower = raw.toLowerCase();
  for (const word of spec.lead) {
    if (lower.startsWith(word) && raw.length > word.length && /\s/.test(raw[word.length])) {
      return raw.slice(word.length).trim();
    }
  }
  return raw.trim();
}

/** What a line says. */
export function parseLine(line: string): ParsedLine {
  const text = line.replace(/^\s*\/?\s*/, '');
  const space = text.search(/\s/);
  const named = space >= 0;
  const first = named ? text.slice(0, space) : text;
  const rawRest = named ? text.slice(space).replace(/^\s+/, '') : '';
  const rest = rawRest.trim();
  const as = (spec: CommandSpec, rawArg: string, verb = BY_VERB.get(spec.verb) ?? null): ParsedLine => ({
    verb, spec, arg: stripLead(spec, rawArg), query: '', named, head: `/${phraseOf(spec)} `, expanded: null,
  });
  const inFull = (spec: CommandSpec, rawArg: string): ParsedLine => {
    const parsed = as(spec, rawArg);
    return {
      ...parsed,
      expanded: `/${phraseOf(spec)}${parsed.arg || (named && spec.arg) ? ' ' : ''}${parsed.arg}`,
    };
  };

  if (isStepShorthand(first)) return as(commandById('step'), rest ? `${first} ${rest}` : first);
  const short = BY_SHORT.get(first);
  if (short) return inFull(short, rawRest);
  const verb = BY_VERB.get(first.toLowerCase());
  if (!verb) {
    const former = BY_FORMER.get(first.toLowerCase());
    if (former?.id === 'step' && first.toLowerCase() !== 'step') return inFull(former, first.toLowerCase() === 'laststep' ? 'last' : 'first');
    if (former) return inFull(former, rawRest);
    return { verb: null, spec: null, arg: '', query: text, named, head: '/', expanded: null };
  }
  const specs = commandsOf(verb.name);
  const object = takeObject(specs, rest);
  if (object) return as(object.spec, object.rest, verb);
  if (rest) {
    // without the object: the one whose own words these are (/open parameters, /export accepted, /open 12)
    const lower = rest.toLowerCase();
    const bare = specs.find(
      (spec) =>
        spec.bare &&
        (spec.arg?.choices?.some((choice) => choice === lower) || (spec.arg?.kind === 'steps' && parseStepTargets(rest) !== null)),
    );
    if (bare) return as(bare, rest, verb);
  }
  const plain = specs.find((spec) => !spec.object);
  if (plain) return as(plain, rawRest, verb);
  if (specs.length === 1 && !startsObject(specs[0], rest)) return as(specs[0], rawRest, verb);
  return { verb, spec: null, arg: '', query: rest, named, head: `/${verb.name} `, expanded: null };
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

/** A choice typed in full, or the unique prefix, substring or fuzzy match of one choice. */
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
  if (containing.length === 1) return containing[0];
  if (containing.length > 1) return null;
  // Never fuzzy-match a query without a letter (/delete run 12 must not match a name holding 1 and 2).
  if (!/\p{L}/u.test(lower)) return null;
  const fuzzy = choices.filter((choice) => fuzzyMatch(lower, choice));
  return fuzzy.length === 1 ? fuzzy[0] : null;
}

function formatBound(value: number): string {
  return Number.isInteger(value) ? value.toLocaleString('en-GB') : String(value);
}

/** Why an argument will not do for the command, from what it takes; null when it will (or the handler is to say). */
export function argProblem(spec: CommandSpec, arg: string, choices: readonly string[]): string | null {
  const take = spec.arg;
  const name = `/${phraseOf(spec)}`;
  const trimmed = arg.trim();
  if (!take) {
    if (!trimmed) return null;
    if (!spec.object) {
      const sibling = commandsOf(spec.verb).find(
        (other) => other.object && other.arg && argProblem(other, trimmed, []) === null,
      );
      if (sibling) return `try /${phraseOf(sibling)} ${trimmed}`;
    }
    return `${name} takes nothing after it`;
  }
  if (!trimmed) return take.optional ? null : `${name} needs ${take.label}`;
  const lower = trimmed.toLowerCase();
  switch (take.kind) {
    case 'choice': {
      const pool = choices.length ? choices : (take.choices ?? []);
      if (matchChoice(trimmed, pool)) return null;
      const hasLetter = /\p{L}/u.test(lower);
      if (pool.some((choice) => (hasLetter ? Boolean(fuzzyMatch(lower, choice)) : choice.toLowerCase().includes(lower)))) {
        return 'several fit: pick one with ↑ and ↓';
      }
      if (!pool.length) return `there is no ${trimmed}`;
      const examples = pool.length > SUGGESTIONS ? pool.slice(0, SUGGESTIONS).join(', ') + ', …' : pool.join(', ');
      return `${trimmed} is not one of: ${examples}`;
    }
    case 'number': {
      if (take.fit && 'fit'.startsWith(lower)) return null;
      const value = Number(trimmed.replace(/\s*(ms|%|px|fps)$/i, ''));
      if (!Number.isFinite(value)) return `${trimmed} is not a number`;
      if (take.min !== undefined && value < take.min) return `at least ${formatBound(take.min)}${take.unit ? ` ${take.unit}` : ''}`;
      if (take.max !== undefined && value > take.max) return `at most ${formatBound(take.max)}${take.unit ? ` ${take.unit}` : ''}`;
      return null;
    }
    case 'time':
      return parseTime(trimmed) === null ? 'a time, as 1:23 or 83.5' : null;
    case 'frames':
      return parseFrames(trimmed) === null ? 'a number of frames, as +5 or -3' : null;
    case 'steps': {
      const pool = choices.length ? choices : (take.choices ?? []);
      if (pool.length && matchChoice(trimmed, pool)) return null;
      if (parseStepTargets(trimmed) !== null) return null;
      if (pool.some((choice) => fuzzyMatch(lower, choice))) return 'several fit: pick one with ↑ and ↓';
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

/** "Baseline", or "2 to Baseline": which one is renamed (null: the open one), and its new name. The words before "to"
 *  only count when they name one, so that a name may hold a "to" of its own. */
export function parseRename(arg: string, names: (which: string) => boolean): { which: string | null; name: string } {
  for (const match of arg.matchAll(/\s+to\s+/gi)) {
    const which = arg.slice(0, match.index).trim();
    const name = arg.slice(match.index + match[0].length).trim();
    if (which && name && names(which)) return { which, name };
  }
  return { which: null, name: arg.trim() };
}

// ── completing what is typed ───────────────────────────────────────────────────────────────────────────────────────

/** Where the letters of a query are in a text, in order (as Sublime Text matches), and how good a match that is: whole
 *  runs of letters and starts of words count for more. Null when they are not all there. */
export function fuzzyMatch(query: string, text: string): { score: number; at: number[] } | null {
  const wanted = query.toLowerCase().replace(/\s+/g, '');
  const lower = text.toLowerCase();
  if (!wanted) return { score: 0, at: [] };
  const whole = lower.indexOf(query.toLowerCase().trim());
  if (whole >= 0) {
    const length = query.trim().length;
    const starts = whole === 0 ? 60 : /[\s\-_.:/#]/.test(lower[whole - 1]) ? 40 : 20;
    return { score: 100 + starts - Math.min(20, lower.length - length), at: Array.from({ length }, (_, i) => whole + i) };
  }
  const at: number[] = [];
  let score = 0;
  let from = 0;
  for (const letter of wanted) {
    // the start of a word further on, when there is one, reads better than the next such letter
    let found = lower.indexOf(letter, from);
    if (found < 0) return null;
    if (found !== from || !at.length) {
      for (let i = found; i >= 0 && i < lower.length; i = lower.indexOf(letter, i + 1)) {
        if (i === 0 || /[\s\-_.:/#]/.test(lower[i - 1])) {
          // only if the rest can still follow
          const rest = wanted.slice(at.length + 1);
          let next = i + 1;
          if ([...rest].every((char) => (next = lower.indexOf(char, next) + 1) > 0)) found = i;
          break;
        }
        if (lower.indexOf(letter, i + 1) < 0) break;
      }
    }
    if (at.length && found === at[at.length - 1] + 1) score += 8;
    else if (found === 0 || /[\s\-_.:/#]/.test(lower[found - 1])) score += 6;
    else score -= 3;
    at.push(found);
    from = found + 1;
  }
  // letters strewn over a text are no match
  return score >= wanted.length ? { score, at } : null;
}

export interface Suggestion {
  /** The line the bar holds once this is taken (Tab, or Enter on it). */
  line: string;
  /** Enter on it runs the line; otherwise there is more to type after it. */
  runs: boolean;
  /** Primary text in the mono face: "delete", "delete run", or a choice value. */
  label: string;
  /** Optional argument signature shown muted after the command name: "[‹steps, all, shown…›]". */
  argLabel?: string;
  /** Short forms shown inline beside the command name. */
  short?: readonly string[];
  /** A few words, in Inter. */
  note: string;
  /** True when this choice is the currently active setting. */
  current?: boolean;
  /** For a setting: its value now, changed in place with ← and →. */
  value?: string;
  /** The setting ← and → change. */
  adjust?: CommandSpec;
  /** Places in `label` that match the query, for highlighting. */
  at?: readonly number[];
  /** The section it stands in, when the list has sections. */
  section?: string;
  /** Not usable here: shown dimmed, with where it is. */
  elsewhere?: string;
}

export interface BarState {
  /** What is being typed: the verb, the object after it, or the argument. */
  mode: 'verb' | 'object' | 'argument';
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
  /** The line can run as it is. Otherwise Enter takes the first suggestion. */
  ready: boolean;
}

/** How many suggestions the list shows at most when filtering. */
export const SUGGESTIONS = 12;

export function argSignature(spec: CommandSpec): string | undefined {
  if (!spec.arg) return undefined;
  return spec.arg.optional ? `[‹${spec.arg.label}›]` : `‹${spec.arg.label}›`;
}

export function argTemplate(spec: CommandSpec): string {
  const sig = argSignature(spec);
  return sig ? `/${phraseOf(spec)} ${sig}` : `/${phraseOf(spec)}`;
}

export function choicesOf(spec: CommandSpec, handler: CommandHandler | undefined): CommandChoice[] {
  const own = (spec.arg?.choices ?? (spec.arg?.fit ? ['fit'] : [])).map((value) => ({ value }));
  const more = handler?.choices?.() ?? [];
  const seen = new Set<string>();
  return [...more, ...own].filter((choice) => {
    if (seen.has(choice.value)) return false;
    seen.add(choice.value);
    return true;
  });
}

function cleanNumber(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** The value of a setting after (1) or before (-1) the one it has now, for ← and → in /set; null when there is none. */
export function adjacentValue(spec: CommandSpec, handler: CommandHandler, by: 1 | -1): string | null {
  const take = spec.arg;
  const now = handler.current?.() ?? null;
  if (!take) return null;
  if (take.kind === 'number' && take.step) {
    const parsed = now === null || now === 'fit' ? Number.NaN : Number(now);
    const min = take.min;
    const max = take.max;
    const moved = Number.isFinite(parsed)
      ? cleanNumber(parsed + by * take.step)
      : cleanNumber(Math.round((((min ?? 0) + (max ?? min ?? 0)) / 2) / take.step) * take.step);
    const bounded = cleanNumber(Math.min(max ?? moved, Math.max(min ?? moved, moved)));
    if (Number.isFinite(parsed) && bounded === cleanNumber(parsed)) return null;
    return String(bounded) === now ? null : String(bounded);
  }
  if (take.kind !== 'choice') return null;
  const values = choicesOf(spec, handler).filter((choice) => choice.suggest !== false).map((choice) => choice.value);
  if (values.length < 2) return null;
  const at = now === null ? -1 : values.indexOf(now);
  const index = at < 0 ? (by > 0 ? 0 : values.length - 1) : (at + by + values.length) % values.length;
  return values[index] ?? null;
}

function numberHint(take: ArgSpec): string {
  const unit = take.unit ? ` ${take.unit}` : '';
  const range =
    take.min !== undefined && take.max !== undefined ? `${formatBound(take.min)} to ${formatBound(take.max)}${unit}` : take.label;
  return take.fit ? `${range}, or fit` : range;
}

const byContext = (a: CommandSpec, b: CommandSpec) =>
  CONTEXT_GROUP_ORDER.indexOf(a.group) - CONTEXT_GROUP_ORDER.indexOf(b.group) || COMMANDS.indexOf(a) - COMMANDS.indexOf(b);

/** A command as a row of the list, under its name in full or under its object alone. */
function commandRow(spec: CommandSpec, lookup: HandlerLookup, label: string, at?: readonly number[]): Suggestion {
  const handler = lookup(handlerKey(spec));
  const now = spec.verb === 'set' ? handler?.current?.() ?? undefined : undefined;
  const unit = spec.arg?.unit && now !== undefined && now !== 'fit' ? ` ${spec.arg.unit}` : '';
  return {
    line: `/${phraseOf(spec)}${spec.arg ? ' ' : ''}`,
    runs: !spec.arg,
    label,
    argLabel: spec.verb === 'set' ? undefined : argSignature(spec),
    short: spec.short,
    note: spec.summary,
    at,
    value: now === undefined ? undefined : `${now}${unit}`,
    adjust: now !== undefined && handler ? spec : undefined,
    elsewhere: handler ? undefined : placeOf(spec),
  };
}

/** Every command usable here, for /help: in the order of VERB_GROUPS, then VERBS, each with its section. */
export function helpRows(lookup: HandlerLookup): Suggestion[] {
  return VERB_GROUPS.flatMap(([group, title]) =>
    VERBS.filter((verb) => verb.group === group).flatMap((verb) =>
      commandsOf(verb.name)
        .filter((spec) => lookup(handlerKey(spec)))
        .map((spec) => ({ ...commandRow(spec, lookup, phraseOf(spec)), section: title })),
    ),
  );
}

/** How well a command fits what is typed of it, by its name, then by the words it is known by. */
function commandFit(spec: CommandSpec, query: string): { score: number; at?: number[] } | null {
  const named = fuzzyMatch(query, phraseOf(spec));
  if (named) return { score: named.score + 100, at: named.at };
  if (query.length < 2) return null;
  const lower = query.toLowerCase();
  const known = [...(spec.also ?? []), ...(spec.former ?? []), ...(spec.keywords ?? [])];
  if (known.some((word) => word.toLowerCase().startsWith(lower))) return { score: 90 };
  if (known.some((word) => word.toLowerCase().includes(lower)) || spec.summary.toLowerCase().includes(lower)) return { score: 40 };
  return null;
}

const EMPTY = { ghost: '', hint: null, detail: null, preview: null, problem: null, ready: false } as const;

/** The list while the first word is typed: the verbs, then whole commands that fit ("zoom" finds /set zoom). */
function verbState(parsed: ParsedLine, lookup: HandlerLookup): BarState {
  const query = parsed.query || (parsed.verb?.name ?? '');
  const usable = (verb: VerbSpec) => commandsOf(verb.name).filter((spec) => lookup(handlerKey(spec)));
  const verbRow = (verb: VerbSpec, at?: readonly number[]): Suggestion => {
    const specs = usable(verb);
    const objects = specs.flatMap((spec) => (spec.object ? [spec.object] : spec.plain ? [spec.plain] : []));
    const alone = specs.length === 1 ? specs[0] : null;
    const label = alone?.object ? phraseOf(alone) : verb.name;
    return {
      line: `/${label}${alone && !alone.arg ? '' : ' '}`,
      runs: Boolean(alone && !alone.arg),
      label,
      argLabel: alone ? argSignature(alone) : undefined,
      short: alone ? alone.short : specs.flatMap((spec) => (spec.object ? [] : spec.short ?? [])),
      note: alone ? alone.summary : objects.length > 5 ? verb.summary : objects.length ? objects.join(', ') : verb.summary,
      at,
    };
  };
  if (!query) {
    const items = VERB_GROUPS.flatMap(([group, title]) =>
      VERBS.filter((verb) => verb.group === group && usable(verb).length).map((verb) => ({ ...verbRow(verb), section: title })),
    );
    return { ...EMPTY, mode: 'verb', spec: null, items };
  }
  const verbs = VERBS.flatMap((verb) => {
    const fits = [verb.name, ...(verb.aliases ?? [])].flatMap((name, index) => {
      const fit = name.startsWith(query.toLowerCase()) ? fuzzyMatch(query, name) : null;
      return fit ? [{ score: fit.score - (index ? 30 : 0), at: index ? undefined : fit.at }] : [];
    });
    const best = fits.sort((a, b) => b.score - a.score)[0];
    return best && usable(verb).length ? [{ verb, ...best }] : [];
  }).sort((a, b) => b.score - a.score);
  const shown = new Set(verbs.map(({ verb }) => verbRow(verb).label));
  const commands = COMMANDS.flatMap((spec) => {
    const fit = commandFit(spec, query);
    return fit && !shown.has(phraseOf(spec)) ? [{ spec, ...fit }] : [];
  }).sort((a, b) => b.score - a.score || byContext(a.spec, b.spec));
  const here = commands.filter(({ spec }) => lookup(handlerKey(spec)));
  const away = query.length >= 3 ? commands.filter(({ spec }) => !lookup(handlerKey(spec))).slice(0, here.length + verbs.length ? 2 : 4) : [];
  const items = [
    ...verbs.map(({ verb, at }) => verbRow(verb, at)),
    ...[...here, ...away].map(({ spec, at }) => commandRow(spec, lookup, phraseOf(spec), at)),
  ].slice(0, SUGGESTIONS);
  const top = items[0];
  const ghost = top && !top.elsewhere && top.label.startsWith(query.toLowerCase()) ? top.label.slice(query.length) : '';
  return {
    ...EMPTY,
    mode: 'verb',
    spec: null,
    items,
    ghost,
    problem: items.length ? null : `nothing here is called ${query}`,
  };
}

/** When the first word is an exact verb, alias, former or short name whose commands cannot be used here. */
function exactUnavailable(first: string, lookup: HandlerLookup): { verb: VerbSpec | null; specs: CommandSpec[] } | null {
  if (!first) return null;
  const short = BY_SHORT.get(first);
  if (short) return lookup(handlerKey(short)) ? null : { verb: null, specs: [short] };
  const verb = BY_VERB.get(first.toLowerCase());
  if (verb) {
    const specs = commandsOf(verb.name);
    return specs.some((spec) => lookup(handlerKey(spec))) ? null : { verb, specs };
  }
  const former = BY_FORMER.get(first.toLowerCase());
  if (former) return lookup(handlerKey(former)) ? null : { verb: null, specs: [former] };
  return null;
}

function unavailableProblem(verb: VerbSpec | null, specs: readonly CommandSpec[]): string {
  const first = specs[0];
  if (specs.length === 1 || !verb) return `/${phraseOf(first)} works ${placeOf(first)}`;
  return `/${verb.name} works ${placeOf(first)}`;
}

/** The list after a verb: its objects, and for /open the things themselves, by name. */
function objectState(parsed: ParsedLine, lookup: HandlerLookup): BarState {
  const verb = parsed.verb as VerbSpec;
  const { query } = parsed;
  const specs = commandsOf(verb.name).sort(byContext);
  const rows = specs.flatMap((spec) => {
    const fit = query ? fuzzyMatch(query, spec.object ?? '') : null;
    const known = query ? commandFit(spec, query) : null;
    if (query && !fit && !(known && known.score <= 90)) return [];
    return [{ spec, score: fit ? fit.score + 60 : known?.score ?? 0, row: commandRow(spec, lookup, spec.object ?? verb.name, fit?.at) }];
  });
  const things = !query
    ? []
    : specs.flatMap((spec) => {
        const handler = lookup(handlerKey(spec));
        if (!handler || spec.arg?.kind === 'text' || spec.fixed !== undefined) return [];
        return choicesOf(spec, handler).flatMap((choice) => {
          const fit = choice.suggest === false ? null : fuzzyMatch(query, choice.value);
          if (!fit) return [];
          const row: Suggestion = {
            line: `/${phraseOf(spec)} ${choice.value}`,
            runs: true,
            label: choice.value,
            note: [spec.object, choice.note].filter(Boolean).join(', '),
            at: fit.at,
          };
          return [{ spec, score: fit.score, row }];
        });
      });
  const here = [...rows.filter(({ row }) => !row.elsewhere), ...things];
  if (query) here.sort((a, b) => b.score - a.score || byContext(a.spec, b.spec));
  const verbUsable = specs.some((spec) => lookup(handlerKey(spec)));
  if (!verbUsable) {
    // Nothing of this verb can be used here: show its commands dimmed with their place, no ghost, and the problem.
    const ownSpecs = commandsOf(verb.name);
    const dimmed = query ? rows.map(({ row }) => row) : ownSpecs.map((spec) => commandRow(spec, lookup, spec.object ?? verb.name));
    return {
      ...EMPTY,
      mode: 'object',
      spec: null,
      items: dimmed.slice(0, query ? SUGGESTIONS : COMMANDS.length),
      problem: dimmed.length ? unavailableProblem(verb, ownSpecs) : `/${verb.name} has no ${query}`,
    };
  }
  const away = rows.filter(({ row }) => row.elsewhere && query.length >= 2).slice(0, here.length ? 2 : 4);
  const items = [...here, ...away].map(({ row }) => row).slice(0, query ? SUGGESTIONS : COMMANDS.length);
  const top = items[0];
  const ghost = query && top && !top.elsewhere && top.label.toLowerCase().startsWith(query.toLowerCase()) ? top.label.slice(query.length) : '';
  return {
    ...EMPTY,
    mode: 'object',
    spec: null,
    items,
    ghost,
    hint: query ? null : verb.name === 'set' ? '← → change the value' : verb.summary,
    problem: items.length ? null : `/${verb.name} has no ${query}`,
  };
}

function argumentState(line: string, parsed: ParsedLine, lookup: HandlerLookup): BarState {
  const spec = parsed.spec as CommandSpec;
  const handler = lookup(handlerKey(spec));
  if (!handler) {
    return {
      ...EMPTY,
      mode: 'argument',
      spec,
      items: [commandRow(spec, lookup, phraseOf(spec))],
      problem: `/${phraseOf(spec)} works ${placeOf(spec)}`,
    };
  }
  const take = spec.arg;
  const value = parsed.arg;
  const head = `/${phraseOf(spec)}`;
  const choices = spec.fixed === undefined ? choicesOf(spec, handler) : [];
  const current = spec.fixed === undefined ? handler.current?.() ?? null : null;
  const defaultValue = handler.defaultValue?.();
  let items: Suggestion[] = [];
  let ghost = '';
  let hint: string | null = null;
  if (take) {
    const rank = (pool: readonly CommandChoice[]) =>
      pool
        .flatMap((choice, index) => {
          const fit = fuzzyMatch(value, choice.value);
          return fit ? [{ choice, index, ...fit }] : [];
        })
        .sort((a, b) => b.score - a.score || a.index - b.index);
    const suggested = rank(choices.filter((choice) => choice.suggest !== false));
    // Hidden aliases (suggest: false) stay accepted when typed, but are listed only if no suggested choice matches.
    const fitting = suggested.length || !value ? suggested : rank(choices.filter((choice) => choice.suggest === false));
    items = fitting.slice(0, value ? SUGGESTIONS : 60).map(({ choice, at }) => ({
      line: `${head} ${choice.value}`,
      runs: choice.runs ?? true,
      label: choice.value,
      note: choice.note ?? '',
      current: current !== null && choice.value === current,
      at,
    }));
    // what it does with nothing typed, first in the list, so that Enter says what it will do
    const alone = take.optional && !value ? handler.describe?.('') ?? null : null;
    if (alone && items.length) items = [{ line: head, runs: true, label: alone, note: '' }, ...items];
    const first = fitting[0]?.choice.value;
    ghost = value && line.endsWith(value) && first?.toLowerCase().startsWith(value.toLowerCase()) ? first.slice(value.length) : '';
    if (take.kind === 'number') hint = numberHint(take);
    else if (take.kind !== 'choice') hint = take.label;
    if (take.optional && !value && take.kind !== 'text') hint = hint ? `${hint}; or nothing` : null;
    if (current !== null && take.kind !== 'choice' && spec.verb !== 'set') hint = `${hint ?? take.label}; now ${current}`;
    if (defaultValue !== undefined) hint = `${hint ?? take.label}; default ${defaultValue}`;
  }
  const options = choices.map((choice) => choice.value);
  const taken = spec.fixed ?? settledValue(spec, value, options);
  // a command that needs an argument says so only once Enter is pressed on it, not while it is still being typed
  const problem = argProblem(spec, value, options) ?? handler.check?.(taken) ?? null;
  return {
    mode: 'argument',
    spec,
    items,
    ghost,
    hint,
    detail: problem ? null : handler.describe?.(taken) ?? null,
    preview: problem ? null : handler.preview?.(taken) ?? null,
    problem,
    ready: !problem,
  };
}

/** The argument a handler is given: a choice in full for what is typed of it. */
export function settledValue(spec: CommandSpec, value: string, options: readonly string[]): string {
  return spec.arg?.kind === 'choice' || spec.arg?.kind === 'steps' ? matchChoice(value, options) ?? value : value;
}

/** What the bar shows for a line: the suggestions, the grey rest of the best one, and what the argument needs. */
export function barState(line: string, lookup: HandlerLookup): BarState {
  const parsed = parseLine(line);
  const text = line.replace(/^\s*\/?\s*/, '');
  const space = text.search(/\s/);
  const first = space >= 0 ? text.slice(0, space) : text;
  if (!parsed.named) {
    // An exact verb, alias, former or short name with nothing usable here puts its dimmed commands first, with no ghost.
    const missed = exactUnavailable(first, lookup);
    if (missed) {
      const own = missed.specs.map((spec) => commandRow(spec, lookup, phraseOf(spec)));
      const seen = new Set(own.map((row) => row.label));
      const loose = verbState({ ...parsed, query: text }, lookup).items.filter((row) => !seen.has(row.label));
      return {
        ...EMPTY,
        mode: 'verb',
        spec: missed.specs.length === 1 ? missed.specs[0] : null,
        items: [...own, ...loose].slice(0, SUGGESTIONS),
        problem: unavailableProblem(missed.verb, missed.specs),
      };
    }
  }
  if (parsed.spec) {
    if (parsed.named || parsed.expanded || parsed.arg) {
      return argumentState(line, parsed, lookup);
    }
    // a verb typed in full without a space after it: it can run, and the list still shows what else begins that way
    const list = verbState({ ...parsed, query: text }, lookup);
    const own = argumentState(line, parsed, lookup);
    const problem = own.ready ? null : list.items.some((item) => !item.elsewhere) ? list.problem : own.problem;
    return { ...list, spec: parsed.spec, detail: own.detail, preview: own.preview, problem, ready: own.ready };
  }
  return parsed.verb && parsed.named ? objectState(parsed, lookup) : verbState({ ...parsed, query: parsed.query || text }, lookup);
}

/** The keyboard shortcuts, for /help keys. */
export const KEYS: ReadonlyArray<[string, string]> = [
  ['/ or : or ⌘K', 'open the command bar'],
  ['enter', 'run the command and close the bar'],
  ['⌘enter / ctrl+enter', 'run the command and keep the bar open'],
  ['tab', 'complete the command or choice'],
  ['← → in /set', 'change the highlighted setting'],
  ['esc in the bar', 'put a preview back and close'],
  ['a, r, u', 'accept, reject, or reset the active step'],
  ['t', 'tag the selected steps, or the active one'],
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
