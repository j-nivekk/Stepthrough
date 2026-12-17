import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COMMANDS,
  KEYS,
  VERBS,
  VERB_GROUPS,
  adjacentValue,
  argNumber,
  argProblem,
  argSignature,
  argTemplate,
  barState,
  choicesOf,
  commandById,
  commandsOf,
  fuzzyMatch,
  handlerKey,
  helpRows,
  isStepShorthand,
  matchChoice,
  parseFrames,
  parseLine,
  parseRename,
  parseStepList,
  parseStepReference,
  parseStepTargets,
  parseTime,
  phraseOf,
  placeOf,
  settledValue,
  type CommandHandler,
} from '../src/lib/commands';

import { buildTagCommandHandler } from '../src/lib/codingCommands';
import type { CandidateFrame, CodingScheme } from '../src/types';
const run = () => undefined;
/** The commands usable "here", as the registry would give them. */
function here(handlers: Record<string, CommandHandler>) {
  return (key: string) => handlers[key];
}

test('table invariants: unique ids, short forms and former names; verbs and does all resolve', () => {
  const ids = COMMANDS.map((command) => command.id);
  assert.equal(new Set(ids).size, ids.length);
  const idSet = new Set(ids);

  const verbNames = VERBS.map((verb) => verb.name);
  assert.equal(new Set(verbNames).size, verbNames.length);
  const allVerbWords = VERBS.flatMap((verb) => [verb.name, ...(verb.aliases ?? [])]);
  assert.equal(new Set(allVerbWords).size, allVerbWords.length);
  const verbWordSet = new Set(allVerbWords);

  const shorts = COMMANDS.flatMap((command) => command.short ?? []);
  assert.equal(new Set(shorts).size, shorts.length);
  const formers = COMMANDS.flatMap((command) => command.former ?? []);
  assert.equal(new Set(formers).size, formers.length);

  for (const command of COMMANDS) {
    assert.ok(verbNames.includes(command.verb), `unknown verb ${command.verb} on ${command.id}`);
    if (command.does) assert.ok(idSet.has(command.does), `unknown does ${command.does} on ${command.id}`);
    for (const short of command.short ?? []) {
      if (verbWordSet.has(short)) {
        assert.equal(parseLine(`/${short}`).spec?.id, command.id, short);
      }
      assert.equal(isStepShorthand(short), false, short);
    }
    for (const former of command.former ?? []) {
      if (verbWordSet.has(former)) {
        assert.equal(parseLine(`/${former}`).spec?.id, command.id, former);
      }
    }
  }

  for (const verb of VERBS) {
    assert.ok(commandsOf(verb.name).length > 0, `verb ${verb.name} has no commands`);
  }
});

test('every old command name and alias still parses to the right command', () => {
  // Literal table of every name and alias from 1.5.6 (HEAD:frontend/src/lib/commands.ts),
  // except /import, /export, /filter and /goto alone which intentionally list their objects.
  const OLD_COMMANDS: ReadonlyArray<[string, string]> = [
    ['top', 'top'],
    ['gg', 'top'],
    ['end', 'end'],
    ['G', 'end'],
    ['projects', 'projects'],
    ['project', 'project'],
    ['analysis', 'analysis'],
    ['exportproject', 'exportproject'],
    ['deleteproject', 'deleteproject'],
    ['rmproject', 'deleteproject'],
    ['settings', 'settings'],
    ['theme', 'theme'],
    ['darkmode', 'theme'],
    ['backdrop', 'backdrop'],
    ['bg', 'backdrop'],
    ['about', 'about'],
    ['help', 'help'],
    ['?', 'help'],
    ['keys', 'keys'],
    ['map', 'keys'],
    ['video', 'video'],
    ['preview', 'preview'],
    ['run', 'run'],
    ['deleterun', 'deleterun'],
    ['rmrun', 'deleterun'],
    ['deleteruns', 'deleterun'],
    ['rmruns', 'deleterun'],
    ['tasks', 'tasks'],
    ['compare', 'compare'],
    ['exportruns', 'exportruns'],
    ['exportrun', 'export'],
    ['w', 'export'],
    ['fold', 'fold'],
    ['review', 'fold'],
    ['unfold', 'unfold'],
    ['workspace', 'unfold'],
    ['analyse', 'analyse'],
    ['analyze', 'analyse'],
    ['type', 'type'],
    ['min', 'min'],
    ['change', 'change'],
    ['statusbar', 'statusbar'],
    ['scrolling', 'scrolling'],
    ['typing', 'typing'],
    ['opening', 'opening'],
    ['text', 'text'],
    ['threshold', 'threshold'],
    ['rate', 'rate'],
    ['preset', 'preset'],
    ['defaults', 'defaults'],
    ['hints', 'hints'],
    ['play', 'play'],
    ['pause', 'pause'],
    ['seek', 'seek'],
    ['frame', 'frame'],
    ['speed', 'speed'],
    ['mark', 'mark'],
    ['player', 'player'],
    ['closepreview', 'closepreview'],
    ['q', 'closepreview'],
    ['step', 'step'],
    ['nextstep', 'nextstep'],
    ['next', 'nextstep'],
    ['prevstep', 'prevstep'],
    ['prev', 'prevstep'],
    ['firststep', 'step'],
    ['laststep', 'step'],
    ['pending', 'pending'],
    ['accept', 'accept'],
    ['a', 'accept'],
    ['reject', 'reject'],
    ['r', 'reject'],
    ['reset', 'reset'],
    ['u', 'reset'],
    ['select', 'select'],
    ['x', 'select'],
    ['view', 'view'],
    ['size', 'size'],
    ['find', 'find'],
    ['title', 'title'],
    ['note', 'note'],
    ['popup', 'popup'],
    ['same', 'same'],
    ['newscreen', 'newscreen'],
    ['playfrom', 'playfrom'],
    ['p', 'playfrom'],
    ['readtext', 'readtext'],
    ['pathway', 'pathway'],
    ['steps', 'steps'],
    ['boxes', 'boxes'],
    ['notes', 'notes'],
    ['detours', 'detours'],
    ['times', 'times'],
    ['legend', 'legend'],
    ['phases', 'phases'],
    ['zoom', 'zoom'],
    ['download', 'download'],
    ['exportfigure', 'download'],
    ['undo', 'undo'],
    ['tutorial', 'guide'],
  ];

  for (const [oldName, expectedId] of OLD_COMMANDS) {
    const alone = parseLine(`/${oldName}`);
    assert.equal(alone.spec?.id, expectedId, `/${oldName} alone`);
    const withArg = parseLine(`/${oldName} 2`);
    assert.equal(withArg.spec?.id, expectedId, `/${oldName} 2`);
    if (oldName === 'firststep') {
      assert.equal(alone.arg, 'first');
    } else if (oldName === 'laststep') {
      assert.equal(alone.arg, 'last');
    } else {
      assert.equal(withArg.arg, '2', `/${oldName} 2 arg`);
    }
  }

  // Case-insensitive old command names, case-sensitive short forms
  assert.equal(parseLine('/Accept 3-7').spec?.id, 'accept');
  assert.equal(parseLine('/title Sign in page').spec?.id, 'title');
  assert.equal(parseLine('/title Sign in page').arg, 'Sign in page');
  assert.equal(parseLine('/download png').spec?.id, 'download');
  assert.equal(parseLine('/download png').arg, 'png');
  assert.equal(parseLine('/G').spec?.id, 'end');
  assert.equal(parseLine('/g').spec, null);

  // Deliberate exceptions: alone they list what they can take; with their words they resolve
  for (const verb of ['import', 'export', 'filter', 'goto']) {
    const alone = parseLine(`/${verb}`);
    assert.equal(alone.spec, null, `/${verb} alone should list objects`);
    assert.ok(alone.verb, `/${verb} should resolve a verb`);
  }
  assert.equal(parseLine('/import videos').spec?.id, 'importvideos');
  assert.equal(parseLine('/import project').spec?.id, 'importproject');
  assert.equal(parseLine('/export accepted').spec?.id, 'export');
  assert.equal(parseLine('/filter pending').spec?.id, 'filter');
  assert.equal(parseLine('/goto parameters').spec?.id, 'goto');
});

test('phrases, singular/plural objects, verb aliases, bare objects and single-command verbs', () => {
  assert.equal(phraseOf(commandById('deleterun')), 'delete run');
  assert.equal(phraseOf(commandById('accept')), 'accept');
  assert.equal(phraseOf(commandById('zoom')), 'set zoom');
  assert.equal(handlerKey(commandById('nextrun')), 'run');
  assert.equal(handlerKey(commandById('deleterun')), 'deleterun');

  // Singular / plural
  assert.equal(parseLine('/delete runs').spec?.id, 'deleterun');
  assert.equal(parseLine('/delete run 2').spec?.id, 'deleterun');
  assert.equal(parseLine('/delete run 2').arg, '2');
  assert.equal(parseLine('/open step 5').spec?.id, 'step');
  assert.equal(parseLine('/open step 5').arg, '5');
  assert.equal(parseLine('/open steps').spec?.id, 'steps');
  assert.equal(parseLine('/open project demo').spec?.id, 'project');
  assert.equal(parseLine('/open projects').spec?.id, 'projects');

  // Verb aliases
  assert.equal(parseLine('/rm run 2').spec?.id, 'deleterun');
  assert.equal(parseLine('/rm run 2').arg, '2');
  assert.equal(parseLine('/go projects').spec?.id, 'projects');
  assert.equal(parseLine('/o top').spec?.id, 'top');
  assert.equal(parseLine('/back run').spec?.id, 'prevrun');
  assert.equal(parseLine('/create phase Intro').spec?.id, 'newphase');
  assert.equal(parseLine('/create phase Intro').arg, 'Intro');

  // Plain verb vs object
  assert.equal(parseLine('/reset').spec?.id, 'reset');
  assert.equal(parseLine('/reset').arg, '');
  assert.equal(parseLine('/reset parameters').spec?.id, 'defaults');
  assert.equal(parseLine('/reset parameters factory').spec?.id, 'defaults');
  assert.equal(parseLine('/reset parameters factory').arg, 'factory');
  assert.equal(parseLine('/reset 3').spec?.id, 'reset');
  assert.equal(parseLine('/reset 3').arg, '3');

  // Bare objects
  assert.equal(parseLine('/export accepted').spec?.id, 'export');
  assert.equal(parseLine('/export accepted').arg, 'accepted');
  assert.equal(parseLine('/export png').spec?.id, 'download');
  assert.equal(parseLine('/export png').arg, 'png');
  assert.equal(parseLine('/filter active').spec?.id, 'tasks');
  assert.equal(parseLine('/filter active').arg, 'active');
  assert.equal(parseLine('/open 12').spec?.id, 'step');
  assert.equal(parseLine('/open 12').arg, '12');
  assert.equal(parseLine('/open parameters').spec?.id, 'goto');
  assert.equal(parseLine('/open parameters').arg, 'parameters');
  assert.equal(parseLine('/show scroll').spec?.id, 'showlabel');
  assert.equal(parseLine('/show scroll').arg, 'scroll');
  assert.equal(parseLine('/show modal closed').spec?.id, 'showlabel');
  assert.equal(parseLine('/show modal closed').arg, 'modal closed');

  // Single-command verbs accept what follows without their object, except object prefixes
  assert.equal(parseLine('/compare').spec?.id, 'compare');
  assert.equal(parseLine('/compare ').spec?.id, 'compare');
  assert.equal(parseLine('/compare ru').spec, null);
  assert.equal(parseLine('/compare ru').query, 'ru');
  assert.equal(parseLine('/compare runs').spec?.id, 'compare');

  assert.equal(parseLine('/duplicate').spec?.id, 'duplicaterun');
  assert.equal(parseLine('/duplicate 2').spec?.id, 'duplicaterun');
  assert.equal(parseLine('/duplicate 2').arg, '2');
  assert.equal(parseLine('/duplicate ru').spec, null);
  assert.equal(parseLine('/duplicate ru').query, 'ru');
  assert.equal(parseLine('/duplicate run 2').spec?.id, 'duplicaterun');
  assert.equal(parseLine('/duplicate run 2').arg, '2');

  assert.equal(parseLine('/copy').spec?.id, 'copypreset');
  assert.equal(parseLine('/copy pre').spec, null);
  assert.equal(parseLine('/copy preset').spec?.id, 'copypreset');

  assert.equal(parseLine('/load').spec?.id, 'loadpreset');
  assert.equal(parseLine('/load {"min":500}').spec?.id, 'loadpreset');
  assert.equal(parseLine('/load {"min":500}').arg, '{"min":500}');
  assert.equal(parseLine('/load pre').spec, null);

  assert.equal(parseLine('/save project').spec?.id, 'preset');
  assert.equal(parseLine('/save project').arg, 'project');
  assert.equal(parseLine('/save pre').spec, null);
  assert.equal(parseLine('/save pre').query, 'pre');
  assert.equal(parseLine('/save preset project').spec?.id, 'preset');
  assert.equal(parseLine('/save preset project').arg, 'project');

  assert.equal(parseLine('/carry').spec?.id, 'carryover');
  assert.equal(parseLine('/carry over').spec?.id, 'carryover');
  assert.equal(parseLine('/carry ov').spec, null);

  assert.equal(parseLine('/hide ').spec?.id, 'hidelabel');
  assert.equal(parseLine('/hide scroll').spec?.id, 'hidelabel');
  assert.equal(parseLine('/hide scroll').arg, 'scroll');
  assert.equal(parseLine('/hide la').spec, null);
  assert.equal(parseLine('/hide label scroll').spec?.id, 'hidelabel');
  assert.equal(parseLine('/hide label scroll').arg, 'scroll');

  // New commands
  assert.equal(parseLine('/open task details 2').spec?.id, 'details');
  assert.equal(parseLine('/open details 2').spec?.id, 'details');
  assert.equal(parseLine('/open step details').spec?.id, 'scores');
  assert.equal(parseLine('/open scores').spec?.id, 'scores');
  assert.equal(parseLine('/show in steps').spec?.id, 'showsteps');
  assert.equal(parseLine('/show in pathway').spec?.id, 'showpathway');
  assert.equal(parseLine('/edit steps').spec?.id, 'editsteps');
  assert.equal(parseLine('/edit phase Intro').spec?.id, 'editphase');
  assert.equal(parseLine('/new phase Onboarding').spec?.id, 'newphase');
  assert.equal(parseLine('/rename phase Intro to Start').spec?.id, 'renamephase');
  assert.equal(parseLine('/delete phase Intro').spec?.id, 'deletephase');
  assert.equal(parseLine('/return s3').spec?.id, 'returnto');
  assert.equal(parseLine('/return none').spec?.id, 'returnto');
  assert.equal(parseLine('/return to s1').spec?.id, 'returnto');
  assert.equal(parseLine('/return to s1').arg, 's1');
  assert.equal(parseLine('/return to ').spec?.id, 'returnto');
  assert.equal(parseLine('/return to ').arg, '');
  assert.equal(parseLine('/stack onto s1').spec?.id, 'same');
  assert.equal(parseLine('/stack onto s1').arg, 's1');
  assert.equal(parseLine('/stack on s1').spec?.id, 'same');
  assert.equal(parseLine('/stack on s1').arg, 's1');
  assert.equal(parseLine('/stack onto ').spec?.id, 'same');
  assert.equal(parseLine('/stack onto ').arg, '');
  assert.equal(parseLine('/set row beside').spec?.id, 'row');
  assert.equal(parseLine('/unstack visits').spec?.id, 'newscreen');
  assert.equal(parseLine('/unstack visits').arg, 'visits');

  // Import and export codebook / template commands
  assert.equal(parseLine('/import codebook').spec?.id, 'importcodebook');
  assert.equal(parseLine('/import coding scheme').spec?.id, 'importcodebook');
  assert.equal(parseLine('/export template').spec?.id, 'exporttemplate');
  assert.equal(parseLine('/export codebook template').spec?.id, 'exporttemplate');
  assert.equal(parseLine('/export codebook').spec?.id, 'exportcodebook');
  assert.equal(parseLine('/export coding scheme').spec?.id, 'exportcodebook');

  const exportBoth = here({ exportcodebook: { run }, exporttemplate: { run } });
  const exportCodeCompletion = barState('/export code', exportBoth);
  assert.equal(exportCodeCompletion.items[0].label, 'codebook');
  assert.equal(exportCodeCompletion.ghost, 'book');
  const exportTempCompletion = barState('/export temp', exportBoth);
  assert.equal(exportTempCompletion.items[0].label, 'template');
  assert.equal(exportTempCompletion.ghost, 'late');
});

test('expanded rewrites old and short names to their full phrase', () => {
  assert.equal(parseLine('/zoom 80').expanded, '/set zoom 80');
  assert.equal(parseLine('/zoom ').expanded, '/set zoom ');
  assert.equal(parseLine('/zoom').expanded, '/set zoom');
  assert.equal(parseLine('/w ').expanded, '/export steps ');
  assert.equal(parseLine('/w accepted').expanded, '/export steps accepted');
  assert.equal(parseLine('/title Sign in page').expanded, '/rename step Sign in page');
  assert.equal(parseLine('/download png').expanded, '/export pathway png');
  assert.equal(parseLine('/exportfigure svg').expanded, '/export pathway svg');
  assert.equal(parseLine('/gg').expanded, '/open top');
  assert.equal(parseLine('/G').expanded, '/open bottom');
  assert.equal(parseLine('/firststep').expanded, '/open step first');
  assert.equal(parseLine('/laststep').expanded, '/open step last');
  assert.equal(parseLine('/rmrun 2').expanded, '/delete run 2');
  assert.equal(parseLine('/set zoom 80').expanded, null);
  assert.equal(parseLine('/12').expanded, null);
});

test('times, frames, numbers and step targets', () => {
  assert.equal(parseTime('1:23'), 83_000);
  assert.equal(parseTime('83.5'), 83_500);
  assert.equal(parseTime('1:02:03'), 3_723_000);
  assert.equal(parseTime('1:x'), null);

  assert.equal(parseFrames(''), 1);
  assert.equal(parseFrames('-3'), -3);
  assert.equal(parseFrames('+5'), 5);
  assert.equal(parseFrames('five'), null);
  assert.equal(parseFrames('9007199254740992'), null);

  assert.equal(argNumber('450'), 450);
  assert.equal(argNumber('450 ms'), 450);
  assert.equal(argNumber('80%'), 80);
  assert.equal(argNumber('fit'), null);
  assert.equal(argNumber('fi'), null);

  assert.equal(isStepShorthand('30'), true);
  assert.equal(isStepShorthand('13a'), true);
  assert.equal(isStepShorthand('s5'), true);
  assert.equal(isStepShorthand('S12'), true);
  assert.equal(isStepShorthand('c14'), true);
  assert.equal(isStepShorthand('s'), false);
  assert.equal(isStepShorthand('c'), false);

  assert.deepEqual(parseStepList('3-5, 9'), [3, 4, 5, 9]);
  assert.deepEqual(parseStepList('3,5,9'), [3, 5, 9]);
  assert.deepEqual(parseStepList('7-5'), [5, 6, 7]);
  assert.deepEqual(parseStepList('5,5'), [5]);
  assert.equal(parseStepList('3-'), null);
  assert.equal(parseStepList(''), null);
  assert.equal(parseStepList('9007199254740992'), null);

  assert.deepEqual(parseStepReference('start - 2'), { numbers: [0, 1, 2], candidates: false });
  assert.deepEqual(parseStepReference('candidate 3-5'), { numbers: [3, 4, 5], candidates: true });

  assert.deepEqual(parseStepTargets('s5'), [{ kind: 'screen', index: 5 }]);
  assert.deepEqual(parseStepTargets('screen 5-7, 9'), [
    { kind: 'screen', index: 5 },
    { kind: 'screen', index: 6 },
    { kind: 'screen', index: 7 },
    { kind: 'screen', index: 9 },
  ]);
  assert.deepEqual(parseStepTargets('c14-16'), [
    { kind: 'candidate', index: 14 },
    { kind: 'candidate', index: 15 },
    { kind: 'candidate', index: 16 },
  ]);
  assert.deepEqual(parseStepTargets('13a-c'), [
    { kind: 'pathStep', label: '13a' },
    { kind: 'pathStep', label: '13b' },
    { kind: 'pathStep', label: '13c' },
  ]);
  assert.deepEqual(parseStepTargets('13-13b'), [
    { kind: 'step', number: 13 },
    { kind: 'pathStep', label: '13a' },
    { kind: 'pathStep', label: '13b' },
  ]);
  assert.deepEqual(parseStepTargets('s3, 12, 13a, c19'), [
    { kind: 'screen', index: 3 },
    { kind: 'step', number: 12 },
    { kind: 'pathStep', label: '13a' },
    { kind: 'candidate', index: 19 },
  ]);
  assert.equal(parseStepTargets('13a-14b'), null);
  assert.equal(parseStepTargets('s'), null);
  assert.equal(parseStepTargets('c'), null);
});

test('matchChoice, fuzzyMatch and argProblem agree on single and ambiguous matches', () => {
  assert.equal(matchChoice('gal', ['grid', 'list', 'gallery']), 'gallery');
  assert.equal(matchChoice('G', ['grid', 'gallery']), null);
  assert.equal(matchChoice('Grid', ['grid', 'gallery']), 'grid');
  assert.equal(matchChoice('checkout', ['2026-11_checkout_flow.mp4', '2026-11_signup.mp4']), '2026-11_checkout_flow.mp4');
  assert.equal(matchChoice('2026', ['2026-11_checkout_flow.mp4', '2026-11_signup.mp4']), null);
  // Unique fuzzy match (e.g. initials) is accepted, matching what the list shows
  assert.equal(matchChoice('mc', ['opening', 'modal', 'modal closed', 'feed swap']), 'modal closed');
  assert.equal(matchChoice('fs', ['opening', 'modal', 'modal closed', 'feed swap']), 'feed swap');
  assert.equal(matchChoice('modal', ['modal', 'modal closed']), 'modal');
  assert.equal(matchChoice('mo', ['modal', 'modal closed']), null);
  // Queries without a letter never fall back to fuzzy matching (/delete run 12 must not match "run 1 (v2)")
  assert.equal(matchChoice('12', ['1', 'run 1 (2026-02)']), null);
  assert.equal(matchChoice('12', ['1st run, try 2', '3rd run']), null);
  assert.equal(argProblem(commandById('deleterun'), '12', ['1', 'run 1 (2026-02)']), '12 is not one of: 1, run 1 (2026-02)');

  const hide = commandById('hidelabel');
  assert.equal(argProblem(hide, 'mc', []), null);
  assert.equal(settledValue(hide, 'mc', choicesOf(hide, undefined).map((c) => c.value)), 'modal closed');
  assert.equal(argProblem(hide, 'mo', []), 'several fit: pick one with ↑ and ↓');
  assert.equal(argProblem(hide, 'zzz', []), 'zzz is not one of: opening, scroll, dwell, navigation, modal, modal closed, feed swap, update');

  const min = commandById('min');
  assert.equal(argProblem(min, '450', []), null);
  assert.equal(argProblem(min, '450 ms', []), null);
  assert.equal(argProblem(min, '50', []), 'at least 100 ms');
  assert.equal(argProblem(min, '20000', []), 'at most 10,000 ms');
  assert.equal(argProblem(min, 'soon', []), 'soon is not a number');
  assert.equal(argProblem(min, '', []), '/set minimum time needs milliseconds');

  const view = commandById('view');
  assert.equal(argProblem(view, 'cards', ['grid', 'list', 'gallery']), 'cards is not one of: grid, list, gallery');
  assert.equal(argProblem(view, 'g', ['grid', 'list', 'gallery']), 'several fit: pick one with ↑ and ↓');

  const accept = commandById('accept');
  assert.equal(argProblem(accept, '', []), null);
  assert.equal(argProblem(accept, 'all', []), null);
  assert.equal(argProblem(accept, 's5', []), null);
  assert.equal(argProblem(accept, 'c14', []), null);
  assert.equal(argProblem(accept, '13a-c', []), null);
  assert.equal(argProblem(accept, 'three', []), 'step, screen or candidate numbers, as 12, 3-7, s5 or c14');
  assert.equal(argProblem(commandById('reset'), 'a', []), 'several fit: pick one with ↑ and ↓');
  assert.equal(argProblem(commandById('step'), 'p', []), 'several fit: pick one with ↑ and ↓');
  assert.equal(argProblem(commandById('same'), 'auto', []), null);
  assert.equal(argProblem(commandById('newscreen'), '', []), null);
  assert.equal(argProblem(commandById('newscreen'), 'all', []), null);
  assert.equal(argProblem(commandById('newscreen'), 'visits', []), null);
  assert.equal(argProblem(commandById('loadpreset'), '', []), null);
  assert.equal(argProblem(commandById('returnto'), 'none', []), null);
  assert.equal(argProblem(commandById('returnto'), 's4', []), null);
  assert.equal(argProblem(commandById('row'), 'beside', []), null);
  assert.equal(argProblem(commandById('size'), 'fit', []), null);
  assert.equal(argProblem(commandById('top'), 'now', []), '/open top takes nothing after it');
  assert.equal(argProblem(commandById('play'), '4', []), 'try /play step 4');
  assert.equal(argProblem(commandById('play'), 'foo', []), '/play takes nothing after it');
});

test('barState: verbs, objects, things by name, /set values, choices, elsewhere, ghost, problems and ready', () => {
  const lookup = here({
    accept: {
      run,
      describe: (arg) => (arg ? `steps ${arg}` : 'step 4'),
      check: (arg) => (arg === '99' ? 'there is no step 99' : null),
      preview: (arg) => ({
        total: 1,
        items: [{ imageUrl: '/thumb.png', label: arg || 'step 4', status: 'pending' }],
      }),
    },
    step: { run, describe: (arg) => `step ${arg}` },
    project: { run, choices: () => [{ value: 'pebble', note: '3 videos' }, { value: 'other', note: '1 video' }] },
    deleterun: { run, choices: () => [{ value: 'run #2', note: '12 steps' }] },
    deleteproject: { run },
    view: { run, current: () => 'grid' },
    size: { run, current: () => '240' },
    min: { run, current: () => '450', defaultValue: () => '600' },
    compare: { run },
    showpathway: { run },
    showlabel: { run },
    hidelabel: { run },
    top: { run },
  });

  // Verbs at / grouped by VERB_GROUPS
  const root = barState('/', lookup);
  assert.equal(root.mode, 'verb');
  assert.ok(root.items.length > 0);
  assert.ok(root.items.every((item) => item.section));
  assert.ok(root.items.some((item) => item.label === 'accept' && item.section === 'review'));
  assert.ok(root.items.some((item) => item.label === 'open' && item.section === 'go to'));
  assert.ok(root.items.some((item) => item.label === 'set' && item.section === 'settings and help'));
  assert.equal(root.ready, false);

  // Objects after /delete
  const del = barState('/delete ', lookup);
  assert.equal(del.mode, 'object');
  assert.deepEqual(
    del.items.map((item) => item.label),
    ['run', 'project'],
  );

  // Things by name after /open peb
  const peb = barState('/open peb', lookup);
  assert.equal(peb.mode, 'object');
  assert.equal(peb.items[0].label, 'pebble');
  assert.equal(peb.items[0].line, '/open project pebble');
  assert.equal(peb.items[0].note, 'project, 3 videos');
  assert.equal(peb.items[0].runs, true);
  assert.equal(peb.ghost, 'ble');

  // Settings with values after /set
  const settings = barState('/set ', lookup);
  assert.equal(settings.mode, 'object');
  assert.equal(settings.hint, '← → change the value');
  const viewRow = settings.items.find((item) => item.label === 'view');
  const sizeRow = settings.items.find((item) => item.label === 'step size');
  const minRow = settings.items.find((item) => item.label === 'minimum time');
  assert.equal(viewRow?.value, 'grid');
  assert.equal(viewRow?.adjust?.id, 'view');
  assert.equal(sizeRow?.value, '240 px');
  assert.equal(minRow?.value, '450 ms');

  // Choices with current, ghost and problem
  const viewState = barState('/set view g', lookup);
  assert.equal(viewState.mode, 'argument');
  assert.deepEqual(
    viewState.items.map((item) => [item.label, item.current]),
    [
      ['grid', true],
      ['gallery', false],
    ],
  );
  assert.equal(viewState.ghost, 'rid');
  assert.equal(viewState.problem, 'several fit: pick one with ↑ and ↓');
  assert.equal(viewState.ready, false);

  const viewReady = barState('/set view gal', lookup);
  assert.equal(viewReady.ready, true);
  assert.equal(viewReady.problem, null);
  assert.equal(viewReady.ghost, 'lery');

  // /hide  lists labels straight away; /show  lists usable objects
  const hideList = barState('/hide ', lookup);
  assert.equal(hideList.mode, 'argument');
  assert.equal(hideList.items.length, 8);
  assert.equal(hideList.items[0].label, 'opening');
  assert.equal(hideList.items[1].label, 'scroll');

  const hideMc = barState('/hide mc', lookup);
  assert.equal(hideMc.items.length, 1);
  assert.equal(hideMc.items[0].label, 'modal closed');
  assert.equal(hideMc.ready, true);
  assert.equal(hideMc.problem, null);

  const showList = barState('/show ', lookup);
  assert.equal(showList.mode, 'object');
  assert.deepEqual(
    showList.items.map((item) => item.label),
    ['in pathway', 'label'],
  );

  // /compare alone is ready to run
  const compareAlone = barState('/compare', lookup);
  assert.equal(compareAlone.spec?.id, 'compare');
  assert.equal(compareAlone.ready, true);
  assert.equal(compareAlone.problem, null);

  // Commands that work elsewhere shown with where, and problem when named
  const away = barState('/zoo', lookup);
  assert.equal(away.items[0].label, 'set zoom');
  assert.equal(away.items[0].elsewhere, 'in a pathway with accepted steps');
  assert.equal(away.ghost, '');
  assert.equal(barState('/zoom', lookup).problem, '/set zoom works in a pathway with accepted steps');
  assert.equal(barState('/set zoom 80', lookup).problem, '/set zoom works in a pathway with accepted steps');
  assert.equal(barState('/undo', lookup).problem, '/undo works in the pathway');
  assert.equal(barState('/qq', lookup).problem, 'nothing here is called qq');

  // Hints, details, previews and handler checks
  assert.equal(barState('/set minimum time ', lookup).hint, '100 to 10,000 ms; default 600');
  assert.equal(barState('/accept', lookup).ready, true);
  assert.equal(barState('/accept', lookup).detail, 'step 4');
  assert.equal(barState('/accept', lookup).preview?.items[0].label, 'step 4');
  assert.equal(barState('/accept 3-7', lookup).detail, 'steps 3-7');
  assert.equal(barState('/accept 99', lookup).problem, 'there is no step 99');
  assert.equal(barState('/accept 99', lookup).ready, false);

  // Step tokens behave identically to /open step <token>
  for (const token of ['12', 's5', 'c14', '13a']) {
    assert.deepEqual(barState(`/${token}`, lookup), barState(`/open step ${token}`, lookup), `/${token}`);
    assert.equal(barState(`/${token}`, lookup).ready, true);
    assert.equal(barState(`/${token}`, lookup).detail, `step ${token}`);
  }
  assert.equal(barState('/s', lookup).mode, 'verb');

  // argSignature and argTemplate
  assert.equal(argSignature(commandById('accept')), '[‹steps, all, shown, pending…›]');
  assert.equal(argTemplate(commandById('accept')), '/accept [‹steps, all, shown, pending…›]');
  assert.equal(argTemplate(commandById('top')), '/open top');
});

test('verb rows name the bare use first when usable, and next/previous cover steps and pathway', () => {
  const full = here({
    reset: { run },
    defaults: { run },
    select: { run },
    selectruns: { run },
    nextstep: { run },
    pending: { run },
    run: { run },
    nextvideo: { run },
    play: { run },
    playfrom: { run },
  });
  const root = barState('/', full);
  assert.equal(root.items.find((item) => item.label === 'reset')?.note, 'steps, parameters');
  assert.equal(root.items.find((item) => item.label === 'select')?.note, 'steps, runs');
  assert.equal(root.items.find((item) => item.label === 'next')?.note, 'step, pending, run, video');
  assert.equal(root.items.find((item) => item.label === 'play')?.note, 'video, step');

  // Without the bare step handler, next only lists the usable objects
  const analysisOnly = here({ run: { run }, nextvideo: { run } });
  assert.equal(barState('/', analysisOnly).items.find((item) => item.label === 'next')?.note, 'run, video');

  // nextstep and prevstep describe and place themselves for both steps and pathway
  assert.equal(barState('/next', here({})).problem, '/next works in the steps or pathway of a finished run');
  assert.equal(barState('/previous', here({})).problem, '/previous works in the steps or pathway of a finished run');
  assert.ok(commandById('nextstep').summary.includes('step') && commandById('nextstep').summary.includes('screen'));
  assert.ok(commandById('prevstep').summary.includes('step') && commandById('prevstep').summary.includes('screen'));
});

test('/return to and /stack onto list choices, and suggest: false aliases only list as a fallback', () => {
  const lookup = here({
    returnto: { run, choices: () => [{ value: 's1', note: 'Home' }, { value: 's2', note: 'Settings' }] },
    same: { run, choices: () => [{ value: 's1', note: 'Home' }] },
    deleterun: {
      run,
      choices: () => [
        { value: 'run #1', note: '15 of 15 reviewed' },
        { value: '1', suggest: false },
        { value: '#1', suggest: false },
        { value: 'run #2', note: '10 of 10 reviewed' },
        { value: '2', suggest: false },
        { value: '#2', suggest: false },
      ],
    },
  });

  // /return to  lists the screens and none; /return to s1 is ready
  const retList = barState('/return to ', lookup);
  assert.equal(retList.mode, 'argument');
  assert.deepEqual(
    retList.items.map((item) => item.label),
    ['s1', 's2', 'none'],
  );
  assert.equal(barState('/return to s1', lookup).ready, true);
  assert.equal(barState('/stack onto s1', lookup).ready, true);
  assert.equal(barState('/stack on s1', lookup).ready, true);
  assert.deepEqual(
    barState('/stack onto ', lookup).items.map((item) => item.label),
    ['s1', 'auto'],
  );

  // /delete run 1 lists only the suggested "run #1", not hidden "1" / "#1" aliases, while still accepting "1"
  const del1 = barState('/delete run 1', lookup);
  assert.deepEqual(
    del1.items.map((item) => item.label),
    ['run #1'],
  );
  assert.equal(del1.ready, true);

  // When no suggested choice matches, hidden aliases are listed as a fallback
  const namedOnly = here({
    deleterun: {
      run,
      choices: () => [
        { value: 'baseline', note: 'run #1' },
        { value: '1', suggest: false },
      ],
    },
  });
  assert.deepEqual(
    barState('/delete run 1', namedOnly).items.map((item) => item.label),
    ['1'],
  );
});

test('unavailable exact verb, alias, former or short name puts dimmed commands first with no ghost and its problem', () => {
  // Opening screen, open review and set read text are usable here, so loose matches would otherwise win.
  const lookup = here({
    opening: { run, current: () => 'on' },
    fold: { run },
    text: { run, current: () => 'off' },
  });

  // Multi-command verb (/stop, alias /abort, and with trailing space /stop )
  for (const typed of ['/stop', '/abort']) {
    const state = barState(typed, lookup);
    assert.equal(state.items[0].label, 'stop run');
    assert.equal(state.items[0].elsewhere, 'while a run is going');
    assert.equal(state.items[1].label, 'stop reading');
    assert.equal(state.items[1].elsewhere, 'while the text of a run is being read');
    assert.equal(state.ghost, '');
    assert.equal(state.ready, false);
    assert.equal(state.problem, '/stop works while a run is going');
  }
  const stopSpace = barState('/stop ', lookup);
  assert.deepEqual(
    stopSpace.items.map((item) => [item.label, item.elsewhere]),
    [
      ['run', 'while a run is going'],
      ['reading', 'while the text of a run is being read'],
    ],
  );
  assert.equal(stopSpace.ghost, '');
  assert.equal(stopSpace.ready, false);
  assert.equal(stopSpace.problem, '/stop works while a run is going');

  // Single-command verbs (/hide, /read) and with trailing space
  const hide = barState('/hide', lookup);
  assert.equal(hide.items[0].label, 'hide label');
  assert.equal(hide.items[0].elsewhere, 'in the steps, when the run has labels');
  assert.ok(hide.items.some((item) => item.label === 'open review' && !item.elsewhere));
  assert.equal(hide.ghost, '');
  assert.equal(hide.ready, false);
  assert.equal(hide.problem, '/hide label works in the steps, when the run has labels');
  assert.equal(barState('/hide ', lookup).problem, '/hide label works in the steps, when the run has labels');
  assert.equal(barState('/hide ', lookup).items[0].elsewhere, 'in the steps, when the run has labels');

  const read = barState('/read', lookup);
  assert.equal(read.items[0].label, 'read text');
  assert.equal(read.items[0].elsewhere, 'in the steps of a finished run');
  assert.ok(read.items.some((item) => item.label === 'set read text' && !item.elsewhere));
  assert.equal(read.ghost, '');
  assert.equal(read.ready, false);
  assert.equal(read.problem, '/read text works in the steps of a finished run');
  assert.equal(barState('/read ', lookup).problem, '/read text works in the steps of a finished run');

  // Former name and short form
  const zoom = barState('/zoom', lookup);
  assert.equal(zoom.items[0].label, 'set zoom');
  assert.equal(zoom.items[0].elsewhere, 'in a pathway with accepted steps');
  assert.equal(zoom.ghost, '');
  assert.equal(zoom.problem, '/set zoom works in a pathway with accepted steps');

  const shortNext = barState('/n', lookup);
  assert.equal(shortNext.items[0].label, 'next');
  assert.equal(shortNext.items[0].elsewhere, 'in the steps or pathway of a finished run');
  assert.equal(shortNext.ghost, '');
  assert.equal(shortNext.problem, '/next works in the steps or pathway of a finished run');

  // A verb with something usable keeps working normally
  const withStop = here({ stoprun: { run }, opening: { run, current: () => 'on' } });
  const stopUsable = barState('/stop', withStop);
  assert.equal(stopUsable.items[0].label, 'stop run');
  assert.equal(stopUsable.items[0].elsewhere, undefined);
  assert.equal(stopUsable.problem, null);
});

test('every conditional command states its real place', () => {
  const conditionalPlaces: ReadonlyArray<[string, string]> = [
    ['project', 'once there is a project'],
    ['renameproject', 'once there is a project'],
    ['exportproject', 'once there is a project'],
    ['deleteproject', 'once there is a project'],
    ['analysis', 'in an open project with videos'],
    ['account', 'when signed in'],
    ['logout', 'when signed in'],
    ['users', 'for admins'],
    ['goto', 'on the analysis page'],
    ['tasks', 'on the analysis page'],
    ['run', 'with a run of the video'],
    ['nextrun', 'with a run of the video'],
    ['prevrun', 'with a run of the video'],
    ['details', 'with a run of the video'],
    ['renamerun', 'with a run of the video'],
    ['deleterun', 'with a run of the video'],
    ['selectruns', 'on the analysis page, once there is a run'],
    ['duplicaterun', 'with a finished run of the video'],
    ['exportruns', 'with a finished run of the video'],
    ['export', 'with a finished run open'],
    ['exportcodebook', 'in an open project with dimensions'],
    ['fold', 'with a finished run open'],
    ['unfold', 'with a finished run open'],
    ['stoprun', 'while a run is going'],
    ['stopreading', 'while the text of a run is being read'],
    ['compare', 'with two finished runs of a video'],
    ['closecomparison', 'while comparing runs'],
    ['carryover', 'while comparing two runs with review to carry over'],
    ['statusbar', 'for phone recordings, on the analysis page'],
    ['showpathway', 'with an accepted step active, in the steps'],
    ['showlabel', 'in the steps, when the run has labels'],
    ['hidelabel', 'in the steps, when the run has labels'],
    ['find', 'in the steps, once text is read'],
    ['detours', 'in a pathway with optional detours'],
    ['download', 'in a finished run (png and svg in the pathway)'],
    ['zoom', 'in a pathway with accepted steps'],
    ['boxes', 'in a pathway with accepted steps'],
    ['notes', 'in a pathway with accepted steps'],
    ['times', 'in a pathway with accepted steps'],
    ['legend', 'in a pathway with accepted steps'],
    ['row', 'in a pathway with accepted steps'],
    ['phases', 'in a pathway with accepted steps'],
    ['showsteps', 'in a pathway with accepted steps'],
    ['editsteps', 'in a pathway with accepted steps'],
    ['editphase', 'in a pathway with accepted steps'],
    ['returnto', 'in a pathway with accepted steps'],
    ['newphase', 'in a pathway with accepted steps'],
    ['renamephase', 'in a pathway with accepted steps'],
    ['deletephase', 'in a pathway with accepted steps'],
    ['step', 'in the steps or pathway of a finished run'],
    ['nextstep', 'in the steps or pathway of a finished run'],
    ['prevstep', 'in the steps or pathway of a finished run'],
    ['accept', 'in the steps or pathway of a finished run'],
    ['reject', 'in the steps or pathway of a finished run'],
    ['reset', 'in the steps or pathway of a finished run'],
    ['same', 'in the steps or pathway of a finished run'],
    ['newscreen', 'in the steps or pathway of a finished run'],
    ['title', 'in the steps or pathway of a finished run'],
    ['note', 'in the steps or pathway of a finished run'],
    ['popup', 'in the steps or pathway of a finished run'],
    ['playfrom', 'in the steps or pathway of a finished run'],
    ['codingscheme', 'in an open project'],
    ['importcodebook', 'in an open project'],
    ['newdimension', 'in an open project'],
    ['newtag', 'in an open project'],
    ['scores', 'in the steps of a finished run'],
    ['tag', 'in the steps of a finished run'],
    ['untag', 'in the steps of a finished run'],
  ];

  for (const [id, expected] of conditionalPlaces) {
    const spec = commandById(id);
    assert.ok(spec.place, `${id} should define its own place`);
    assert.equal(placeOf(spec), expected, id);
  }
});

test('fuzzyMatch scores prefixes, word starts, substrings and initials, and rejects scattered letters', () => {
  const prefix = fuzzyMatch('del', 'delete run');
  const word = fuzzyMatch('run', 'delete run');
  const middle = fuzzyMatch('ete', 'delete run');
  const initials = fuzzyMatch('dr', 'delete run');
  assert.ok(prefix && word && middle && initials);
  assert.ok(prefix.score > word.score);
  assert.ok(word.score > middle.score);
  assert.ok(middle.score > initials.score);
  assert.deepEqual(prefix.at, [0, 1, 2]);
  assert.deepEqual(word.at, [7, 8, 9]);
  assert.deepEqual(initials.at, [0, 7]);
  assert.deepEqual(fuzzyMatch('mc', 'modal closed')?.at, [0, 6]);
  assert.deepEqual(fuzzyMatch('', 'anything'), { score: 0, at: [] });
  assert.equal(fuzzyMatch('axz', 'abxcdefz'), null);
  assert.equal(fuzzyMatch('xyz', 'delete run'), null);
});

test('adjacentValue moves numbers within bounds without float noise, starts sensibly from fit, and wraps choices', () => {
  const size = commandById('size'); // 120..420, step 20, fit
  assert.equal(adjacentValue(size, { run, current: () => 'fit' }, 1), '280');
  assert.equal(adjacentValue(size, { run, current: () => 'fit' }, -1), '280');
  assert.equal(adjacentValue(size, { run, current: () => '120' }, -1), null);
  assert.equal(adjacentValue(size, { run, current: () => '120' }, 1), '140');
  assert.equal(adjacentValue(size, { run, current: () => '420' }, 1), null);
  assert.equal(adjacentValue(size, { run, current: () => '410' }, 1), '420');

  const zoom = commandById('zoom'); // 25..150, step 10, fit
  assert.equal(adjacentValue(zoom, { run, current: () => 'fit' }, 1), '90');
  assert.equal(adjacentValue(zoom, { run, current: () => 'fit' }, -1), '90');
  assert.equal(adjacentValue(zoom, { run, current: () => '25' }, -1), null);
  assert.equal(adjacentValue(zoom, { run, current: () => '150' }, 1), null);

  // Floating-point noise rounded cleanly (0.1 + 0.05 === 0.15)
  const change = commandById('change'); // 0.01..25, step 0.05
  assert.equal(adjacentValue(change, { run, current: () => '0.1' }, 1), '0.15');
  assert.equal(adjacentValue(change, { run, current: () => '0.01' }, 1), '0.06');
  assert.equal(adjacentValue(change, { run, current: () => '0.01' }, -1), null);

  // Choices wrap in both directions
  const view = commandById('view'); // grid, list, gallery
  assert.equal(adjacentValue(view, { run, current: () => 'grid' }, 1), 'list');
  assert.equal(adjacentValue(view, { run, current: () => 'gallery' }, 1), 'grid');
  assert.equal(adjacentValue(view, { run, current: () => 'grid' }, -1), 'gallery');
  assert.equal(adjacentValue(view, { run, current: () => null }, 1), 'grid');
  assert.equal(adjacentValue(view, { run, current: () => null }, -1), 'gallery');
});

test('parseRename splits on "to" only when the left side names an existing item', () => {
  const known = new Set(['2', 'Draft', 'Sign in to home']);
  const has = (which: string) => known.has(which);
  assert.deepEqual(parseRename('Baseline', has), { which: null, name: 'Baseline' });
  assert.deepEqual(parseRename('2 to Baseline', has), { which: '2', name: 'Baseline' });
  assert.deepEqual(parseRename('2 TO Baseline', has), { which: '2', name: 'Baseline' });
  assert.deepEqual(parseRename('Go to checkout', has), { which: null, name: 'Go to checkout' });
  assert.deepEqual(parseRename('Draft to Go to checkout', has), { which: 'Draft', name: 'Go to checkout' });
  assert.deepEqual(parseRename('Sign in to home to Onboarding', has), { which: 'Sign in to home', name: 'Onboarding' });
});

test('helpRows returns usable commands ordered by VERB_GROUPS then VERBS with sections', () => {
  const lookup = here({
    help: { run },
    view: { run, current: () => 'grid' },
    top: { run },
    accept: { run },
    play: { run },
    deleterun: { run },
    zoom: { run, current: () => '80' },
  });
  const rows = helpRows(lookup);
  assert.deepEqual(
    rows.map((row) => [row.section, row.label]),
    [
      ['review', 'accept'],
      ['go to', 'open top'],
      ['the video', 'play'],
      ['make, change and take out', 'delete run'],
      ['settings and help', 'set view'],
      ['settings and help', 'set zoom'],
      ['settings and help', 'help'],
    ],
  );
  const groupTitles = VERB_GROUPS.map(([, title]) => title);
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(groupTitles.indexOf(rows[i - 1].section!) <= groupTitles.indexOf(rows[i].section!));
  }
  assert.equal(rows.find((row) => row.label === 'set view')?.value, 'grid');
  assert.equal(rows.find((row) => row.label === 'set zoom')?.value, '80 %');
  assert.equal(rows.every((row) => !row.elsewhere), true);
});

test('KEYS documents the bar shortcuts and keys that open it', () => {
  const joined = KEYS.map(([key, note]) => `${key} ${note}`).join('\n').toLowerCase();
  assert.ok(joined.includes('⌘k'));
  assert.ok(joined.includes(':'));
  assert.ok(joined.includes('enter'));
  assert.ok(joined.includes('⌘enter'));
  assert.ok(joined.includes('tab'));
  assert.ok(joined.includes('/set'));
  assert.ok(joined.includes('preview'));
  assert.ok(joined.includes('tag'));
  for (const [key, note] of KEYS) {
    assert.ok(!key.includes('·') && !note.includes('·'));
    assert.ok(!key.includes('—') && !note.includes('—'));
  }
});

test('coding scheme commands parse, complete tags and dimensions, preview steps and explain unknown tags', async () => {
  assert.equal(parseLine('/open coding scheme').spec?.id, 'codingscheme');
  assert.equal(parseLine('/open scheme').spec?.id, 'codingscheme');
  assert.equal(parseLine('/new dimension Type of post').spec?.id, 'newdimension');
  assert.equal(parseLine('/new dimension Type of post').arg, 'Type of post');
  assert.equal(parseLine('/new tag Type of post: Reel').spec?.id, 'newtag');
  assert.equal(parseLine('/new tag Type of post: Reel').arg, 'Type of post: Reel');
  assert.equal(parseLine('/tag reel').spec?.id, 'tag');
  assert.equal(parseLine('/tag reel').arg, 'reel');
  assert.equal(parseLine('/tag').spec?.id, 'tag');
  assert.equal(parseLine('/tag').arg, '');
  assert.equal(parseLine('/open step details').spec?.id, 'scores');
  assert.equal(parseLine('/open scores').spec?.id, 'scores');
  assert.equal(parseLine('/untag type of post: other').spec?.id, 'untag');
  assert.equal(parseLine('/untag type of post: other').arg, 'type of post: other');

  const scheme: CodingScheme = {
    dimensions: [
      {
        id: 'd1',
        name: 'type of post',
        short_name: null,
        description: null,
        multiple: false,
        column: 'tags_type_of_post',
        tags: [
          { id: 't1', name: 'reel', description: null, step_count: 2 },
          { id: 't2', name: 'other', description: null, step_count: 1 },
        ],
      },
      {
        id: 'd2',
        name: 'gesture',
        short_name: null,
        description: null,
        multiple: true,
        column: 'tags_gesture',
        tags: [{ id: 't3', name: 'other', description: null, step_count: 0 }],
      },
      {
        id: 'd3',
        name: 'did the user finish watching?',
        short_name: 'finished',
        description: null,
        multiple: false,
        column: 'tags_did_the_user_finish_watching',
        tags: [{ id: 't4', name: 'yes', description: null, step_count: 0 }],
      },
    ],
  };

  const s1 = { id: 'c1', detector_index: 1, status: 'accepted', image_url: '/1.png' } as CandidateFrame;
  const s2 = { id: 'c2', detector_index: 2, status: 'accepted', image_url: '/2.png' } as CandidateFrame;
  const calls: Array<{ ids: string[]; add: string[]; remove: string[]; reportError?: string }> = [];
  const openedPopover: string[][] = [];
  const ctx = {
    scheme,
    selected: [s1, s2],
    active: s1,
    stepName: (step: CandidateFrame) => `step ${step.detector_index}`,
    preview: (steps: CandidateFrame[], heading?: string) => ({
      total: steps.length,
      heading,
      items: steps.map((step) => ({ imageUrl: step.image_url, label: `step ${step.detector_index}` })),
    }),
    tagSteps: async (ids: string[], delta: { add: string[]; remove: string[] }, options?: { reportError?: string }) => {
      calls.push({ ids, ...delta, reportError: options?.reportError });
    },
    openTagPopover: (ids: string[]) => {
      openedPopover.push(ids);
    },
  };

  const lookup = here({
    tag: buildTagCommandHandler('add', ctx),
    untag: buildTagCommandHandler('remove', ctx),
    newtag: {
      run,
      choices: () => scheme.dimensions.map((d) => ({ value: `${d.name}: `, note: `${d.tags.length} tags`, runs: false })),
    },
  });

  // Completions from scheme: empty /tag offers opening the popover first, then tagLabel values
  const tagList = barState('/tag ', lookup);
  assert.equal(tagList.ready, true);
  assert.equal(tagList.detail, 'choose tags for the 2 selected steps');
  assert.deepEqual(
    tagList.items.map((item) => item.label),
    ['choose tags for the 2 selected steps', 'reel', 'type of post: other', 'gesture: other', 'finished: yes'],
  );

  // Running /tag with no argument opens the popover synchronously (not a Promise) so focus lands in its filter field
  const emptyTagResult = lookup('tag')?.run('');
  assert.equal(emptyTagResult, undefined);
  assert.deepEqual(openedPopover, [['c1', 'c2']]);

  // With one active step and no selection, /tag describes that single step
  const singleLookup = here({ tag: buildTagCommandHandler('add', { ...ctx, selected: [] }) });
  assert.equal(barState('/tag', singleLookup).detail, 'choose tags for step 1');
  singleLookup('tag')?.run('');
  assert.deepEqual(openedPopover[1], ['c1']);

  // Ready with preview of selected steps
  const tagReel = barState('/tag reel', lookup);
  assert.equal(tagReel.ready, true);
  assert.equal(tagReel.preview?.total, 2);
  assert.equal(tagReel.preview?.heading, '2 selected steps');

  // Ambiguous tag reports which dimensions have it
  const tagAmbig = barState('/tag other', lookup);
  assert.equal(tagAmbig.ready, false);
  assert.ok(tagAmbig.problem?.includes('type of post') && tagAmbig.problem?.includes('gesture'));

  // Unknown tag explains how to make it
  const tagUnknown = barState('/tag carousel', lookup);
  assert.equal(tagUnknown.ready, false);
  assert.ok(tagUnknown.problem?.includes('/new tag'));

  // /new tag dimension completions do not run immediately on Enter (runs: false)
  const newTagList = barState('/new tag ', lookup);
  assert.deepEqual(
    newTagList.items.map((item) => [item.label, item.runs]),
    [
      ['type of post: ', false],
      ['gesture: ', false],
      ['did the user finish watching?: ', false],
    ],
  );

  // Executing /tag and /untag passes the right deltas and uses tagLabel in descriptions and messages
  assert.equal(barState('/tag yes', lookup).detail, 'tag the 2 selected steps with finished: yes');
  const added = await lookup('tag')?.run('reel');
  assert.equal(added, 'tagged the 2 selected steps with reel');
  const addedShort = await lookup('tag')?.run('finished: yes');
  assert.equal(addedShort, 'tagged the 2 selected steps with finished: yes');
  const removed = await lookup('untag')?.run('gesture: other');
  assert.equal(removed, 'removed gesture: other from the 2 selected steps');
  assert.deepEqual(calls, [
    { ids: ['c1', 'c2'], add: ['t1'], remove: [], reportError: 'handled' },
    { ids: ['c1', 'c2'], add: ['t4'], remove: [], reportError: 'handled' },
    { ids: ['c1', 'c2'], add: [], remove: ['t3'], reportError: 'handled' },
  ]);
});
