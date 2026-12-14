import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COMMANDS,
  CONTEXT_GROUP_ORDER,
  argProblem,
  argTemplate,
  barState,
  findCommand,
  isStepShorthand,
  matchChoice,
  parseFrames,
  parseLine,
  parseStepList,
  parseStepReference,
  parseStepTargets,
  parseTime,
  type CommandHandler,
} from '../src/lib/commands';

const run = () => undefined;
/** The commands usable "here", as the registry would give them. */
function here(handlers: Record<string, CommandHandler>) {
  return (name: string) => handlers[name];
}

test('every command has a name of its own, and short forms that are no other command', () => {
  const names = COMMANDS.map((command) => command.name);
  assert.equal(new Set(names).size, names.length);
  const aliases = COMMANDS.flatMap((command) => command.aliases ?? []);
  assert.equal(new Set(aliases).size, aliases.length);
  for (const alias of aliases) assert.ok(!names.includes(alias), alias);
});

test('a line is a name and what follows it', () => {
  assert.deepEqual(parseLine('/accept 3-7'), { name: 'accept', arg: '3-7', named: true });
  assert.deepEqual(parseLine('/acc'), { name: 'acc', arg: '', named: false });
  assert.deepEqual(parseLine('/title  Sign in page '), { name: 'title', arg: 'Sign in page', named: true });
  assert.deepEqual(parseLine('/'), { name: '', arg: '', named: false });
});

test('short forms are typed as they are, names in any case, and a number alone is a step', () => {
  assert.equal(findCommand('gg')?.name, 'top');
  assert.equal(findCommand('G')?.name, 'end');
  assert.equal(findCommand('a')?.name, 'accept');
  assert.equal(findCommand('Accept')?.name, 'accept');
  assert.equal(findCommand('exportfigure')?.name, 'download');
  assert.equal(findCommand('next')?.name, 'nextstep');
  assert.equal(findCommand('review')?.name, 'fold');
  assert.equal(findCommand('workspace')?.name, 'unfold');
  assert.equal(findCommand('undo')?.name, 'undo');
  assert.equal(findCommand('theme')?.name, 'theme');
  assert.equal(findCommand('darkmode')?.name, 'theme');
  assert.equal(findCommand('backdrop')?.name, 'backdrop');
  assert.equal(findCommand('bg')?.name, 'backdrop');
  assert.equal(findCommand('deleteproject')?.name, 'deleteproject');
  assert.equal(findCommand('rmproject')?.name, 'deleteproject');
  assert.equal(findCommand('deleterun')?.name, 'deleterun');
  assert.equal(findCommand('rmrun')?.name, 'deleterun');
  assert.equal(findCommand('deleteruns')?.name, 'deleterun');
  assert.equal(findCommand('rmruns')?.name, 'deleterun');
  for (const key of ['j', 'k', 'i', 'l']) assert.equal(findCommand(key), null);
  assert.equal(findCommand('w')?.name, 'export');
  assert.equal(findCommand('q')?.name, 'closepreview');
  assert.equal(findCommand('30')?.name, 'step');
  assert.equal(findCommand('13a')?.name, 'step');
  assert.equal(findCommand('s5')?.name, 'step');
  assert.equal(findCommand('S12')?.name, 'step');
  assert.equal(findCommand('c14')?.name, 'step');
  assert.equal(isStepShorthand('s'), false);
  assert.equal(isStepShorthand('c'), false);
  assert.equal(findCommand('nope'), null);
});

test('times, frames and lists of steps', () => {
  assert.equal(parseTime('1:23'), 83_000);
  assert.equal(parseTime('83.5'), 83_500);
  assert.equal(parseTime('1:02:03'), 3_723_000);
  assert.equal(parseTime('1:x'), null);
  assert.equal(parseFrames(''), 1);
  assert.equal(parseFrames('-3'), -3);
  assert.equal(parseFrames('+5'), 5);
  assert.equal(parseFrames('five'), null);
  assert.equal(parseFrames('9007199254740992'), null);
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

test('a choice matches exact, unique prefix, or unique substring', () => {
  assert.equal(matchChoice('gal', ['grid', 'list', 'gallery']), 'gallery');
  assert.equal(matchChoice('G', ['grid', 'gallery']), null);
  assert.equal(matchChoice('Grid', ['grid', 'gallery']), 'grid');
  assert.equal(matchChoice('checkout', ['2026-11_checkout_flow.mp4', '2026-11_signup.mp4']), '2026-11_checkout_flow.mp4');
  assert.equal(matchChoice('2026', ['2026-11_checkout_flow.mp4', '2026-11_signup.mp4']), null);
});

test('what an argument needs is said before Enter, including semantic step keywords', () => {
  const min = findCommand('min')!;
  assert.equal(argProblem(min, '450', []), null);
  assert.equal(argProblem(min, '450 ms', []), null);
  assert.equal(argProblem(min, '50', []), 'at least 100 ms');
  assert.equal(argProblem(min, 'soon', []), 'soon is not a number');
  assert.equal(argProblem(min, '', []), '/min needs milliseconds');
  const view = findCommand('view')!;
  assert.equal(argProblem(view, 'cards', ['grid', 'list', 'gallery']), 'cards is not one of: grid, list, gallery');
  assert.equal(argProblem(view, 'g', ['grid', 'list', 'gallery']), 'choose a match with the arrow keys or type its full name');
  assert.equal(argProblem(findCommand('accept')!, '', []), null);
  assert.equal(argProblem(findCommand('accept')!, 'all', []), null);
  assert.equal(argProblem(findCommand('accept')!, 'shown', []), null);
  assert.equal(argProblem(findCommand('accept')!, 'pending', []), null);
  assert.equal(argProblem(findCommand('accept')!, 'rejected', []), null);
  assert.equal(argProblem(findCommand('accept')!, 'selected', []), null);
  assert.equal(argProblem(findCommand('accept')!, 'visible', ['all', 'shown', 'visible', 'pending']), null);
  assert.equal(argProblem(findCommand('accept')!, 's5', []), null);
  assert.equal(argProblem(findCommand('accept')!, 'c14', []), null);
  assert.equal(argProblem(findCommand('accept')!, '13a-c', []), null);
  assert.equal(argProblem(findCommand('accept')!, 'three', []), 'step, screen or candidate numbers, as 12, 3-7, s5 or c14');
  assert.equal(argProblem(findCommand('reset')!, 'a', []), 'choose a match with the arrow keys or type its full name');
  assert.equal(argProblem(findCommand('select')!, 'pending', []), null);
  assert.equal(argProblem(findCommand('select')!, 'accepted', []), null);
  assert.equal(argProblem(findCommand('select')!, 'rejected', []), null);
  assert.equal(argProblem(findCommand('step')!, 'next', []), null);
  assert.equal(argProblem(findCommand('step')!, 'pending', []), null);
  assert.equal(argProblem(findCommand('step')!, 'p', []), 'choose a match with the arrow keys or type its full name');
  assert.equal(argProblem(findCommand('same')!, 'auto', []), null);
  assert.equal(argProblem(findCommand('preset')!, 'copy', []), null);
  assert.equal(argProblem(findCommand('preset')!, 'project', []), null);
  assert.equal(argProblem(findCommand('preset')!, 'universal', []), null);
  assert.equal(argProblem(findCommand('theme')!, '', []), null);
  assert.equal(argProblem(findCommand('theme')!, 'dark', []), null);
  assert.equal(argProblem(findCommand('theme')!, 'light', []), null);
  assert.equal(argProblem(findCommand('theme')!, 'system', []), null);
  assert.equal(argProblem(findCommand('theme')!, 'auto', ['dark', 'light', 'system', 'auto']), null);
  assert.equal(argProblem(findCommand('backdrop')!, '', []), null);
  assert.equal(argProblem(findCommand('backdrop')!, 'off', []), null);
  assert.equal(argProblem(findCommand('backdrop')!, 'random', []), null);
  assert.equal(argProblem(findCommand('backdrop')!, 'fields', []), null);
  assert.equal(argProblem(findCommand('backdrop')!, 'cards', []), null);
  assert.equal(argProblem(findCommand('backdrop')!, 'trails', []), null);
  assert.equal(argProblem(findCommand('backdrop')!, 'strips', []), null);
  assert.equal(argProblem(findCommand('backdrop')!, 'scan', []), null);
  assert.equal(argProblem(findCommand('backdrop')!, 'topo', []), null);
  assert.notEqual(argProblem(findCommand('backdrop')!, 'matrix', []), null);
  assert.equal(argProblem(findCommand('deleteproject')!, '', []), null);
  assert.equal(argProblem(findCommand('deleteproject')!, 'Demo', ['Demo', 'Other']), null);
  assert.equal(argProblem(findCommand('deleterun')!, '', []), null);
  assert.equal(argProblem(findCommand('deleterun')!, 'selected', []), null);
  assert.equal(argProblem(findCommand('deleterun')!, 'all', []), null);
  assert.equal(argProblem(findCommand('deleterun')!, '2', ['run 2', '2', '#2', 'selected', 'all']), null);
  assert.equal(argProblem(findCommand('note')!, '', []), '/note needs text');
  assert.equal(argProblem(findCommand('size')!, 'fit', []), null);
  assert.equal(argProblem(findCommand('top')!, 'now', []), '/top takes nothing after it');
});

test('while the name is typed: usable here first, context-first when empty, and match highlighting', () => {
  const lookup = here({ accept: { run }, filter: { run }, find: { run }, top: { run }, newscreen: { run }, readtext: { run } });
  const typed = barState('/ac', lookup);
  assert.equal(typed.mode, 'commands');
  assert.equal(typed.items[0].label, '/accept');
  assert.equal(typed.items[0].argLabel, '[‹steps, all, shown, pending…›]');
  assert.equal(argTemplate(findCommand('accept')!), '/accept [‹steps, all, shown, pending…›]');
  assert.equal(typed.items[0].line, '/accept ');
  assert.deepEqual(typed.items[0].matchRange, [1, 3]);
  assert.equal(typed.ghost, 'cept');
  // substring matching in command names highlights the matched span without ghost text
  const sub = barState('/screen', lookup);
  assert.equal(sub.items[0].label, '/newscreen');
  assert.deepEqual(sub.items[0].matchRange, [4, 10]);
  assert.equal(sub.ghost, '');
  // keyword matching surfaces related commands
  const ocr = barState('/ocr', lookup);
  assert.ok(ocr.items.some((item) => item.label === '/readtext'));
  assert.ok(ocr.items.some((item) => item.label === '/find'));
  // a command of the pathway, typed in the steps: listed dimmed, with where it works
  const away = barState('/zo', lookup);
  assert.equal(away.items[0].elsewhere, 'in the pathway');
  assert.equal(away.ghost, '');
  assert.equal(barState('/zoom', lookup).problem, '/zoom works in the pathway');
  assert.equal(barState('/qq', lookup).problem, 'there is no /qq');
  // an empty line lists all that is usable here, ordered context-first (steps before everywhere)
  const empty = barState('/', lookup);
  assert.equal(empty.items.length, 6);
  const groups = empty.items.map((item) => item.group!);
  for (let i = 1; i < groups.length; i += 1) {
    assert.ok(CONTEXT_GROUP_ORDER.indexOf(groups[i - 1]) <= CONTEXT_GROUP_ORDER.indexOf(groups[i]));
  }
  assert.equal(empty.items[0].group, 'steps');
  assert.equal(empty.items[empty.items.length - 1].group, 'everywhere');
});

test('aliases accompany command suggestions and lead to the same contextual action', () => {
  const lookup = here({ top: { run }, export: { run }, exportproject: { run }, download: { run }, fold: { run }, unfold: { run }, theme: { run } });
  assert.deepEqual(barState('/gg', lookup).items[0].aliases, ['gg']);
  assert.equal(barState('/gg', lookup).items[0].line, '/top');
  assert.equal(barState('/review', lookup).items[0].line, '/fold');
  assert.equal(barState('/workspace', lookup).items[0].line, '/unfold');
  assert.equal(barState('/dark', lookup).items[0].line, '/theme ');
  assert.equal(barState('/light', lookup).items[0].line, '/theme ');
  const exports = barState('/export', lookup).items;
  assert.deepEqual(exports.map((item) => item.line), ['/export ', '/exportproject ', '/download ', '/exportruns ']);
  assert.deepEqual(exports[2].aliases, ['exportfigure']);
  assert.equal(barState('/exp', lookup).items[0].line, '/export ');
  assert.deepEqual(barState('/exportfigure ', lookup).items.map((item) => item.label), ['png', 'svg']);
  assert.deepEqual(barState('/w ', lookup).items.map((item) => item.line), ['/w accepted', '/w all']);
  const deleteLookup = here({ deleteproject: { run }, deleterun: { run } });
  assert.deepEqual(barState('/rm', deleteLookup).items.map((item) => item.line), ['/deleterun ', '/deleteproject ']);
  assert.deepEqual(barState('/delete', deleteLookup).items.map((item) => item.line), ['/deleterun ', '/deleteproject ']);
});

test('once the name is typed: choices, substring matching, current flag, and step details', () => {
  const lookup = here({
    view: { run, current: () => 'grid' },
    min: { run, current: () => '450', defaultValue: () => '600' },
    accept: { run, describe: (arg) => (arg ? `steps ${arg}` : 'step 4'), check: (arg) => (arg === '99' ? 'there is no step 99' : null) },
    run: { run, choices: () => [{ value: 'run #3', note: '12 of 40 reviewed' }, { value: '3', suggest: false }] },
    video: { run, choices: () => [{ value: '2026-11_checkout_flow.mp4' }, { value: '2026-11_signup.mp4' }] },
    step: { run },
  });
  const view = barState('/view g', lookup);
  assert.equal(view.mode, 'argument');
  assert.deepEqual(view.items.map((item) => item.line), ['/view grid', '/view gallery']);
  assert.equal(view.items[0].current, true);
  assert.equal(view.items[1].current, false);
  assert.deepEqual(view.items[0].matchRange, [0, 1]);
  assert.equal(view.ghost, 'rid');
  assert.equal(barState('/view g ', lookup).items[0].line, '/view grid');
  // substring matching on video filenames highlights the matched span without ghost text
  const videoSub = barState('/video checkout', lookup);
  assert.equal(videoSub.items[0].label, '2026-11_checkout_flow.mp4');
  assert.deepEqual(videoSub.items[0].matchRange, [8, 16]);
  assert.equal(videoSub.ghost, '');
  assert.equal(videoSub.problem, null);
  assert.equal(barState('/min ', lookup).hint, '100 to 10,000 ms; now 450; default 600');
  assert.equal(barState('/min 20', lookup).problem, 'at least 100 ms');
  assert.equal(barState('/accept ', lookup).detail, 'step 4');
  assert.equal(barState('/a 3-7', lookup).detail, 'steps 3-7');
  assert.equal(barState('/accept all', lookup).detail, 'steps all');
  assert.equal(barState('/accept 99', lookup).problem, 'there is no step 99');
  assert.deepEqual(barState('/run ', lookup).items.map((item) => [item.label, item.note]), [
    ['run #3', '12 of 40 reviewed'],
    ['next', ''],
    ['previous', ''],
  ]);
  assert.equal(barState('/30', lookup).mode, 'argument');
  assert.equal(barState('/30', lookup).problem, null);
  assert.equal(barState('/s5', lookup).mode, 'argument');
  assert.equal(barState('/s5', lookup).problem, null);
  assert.equal(barState('/c14', lookup).mode, 'argument');
  assert.equal(barState('/c14', lookup).problem, null);
  assert.equal(barState('/13a', lookup).mode, 'argument');
  assert.equal(barState('/13a', lookup).problem, null);
  assert.equal(barState('/s', lookup).mode, 'commands');
  assert.equal(barState('/30 ', lookup).problem, null);
  assert.equal(barState('/30 8', lookup).problem, '/30 takes nothing after it');
  assert.equal(barState('/s5 extra', lookup).problem, '/s5 takes nothing after it');
  assert.equal(barState('/run 3', lookup).problem, null);

  // Live previews populate both when typing an exact command and when passing targets.
  const previewLookup = here({
    reject: {
      run,
      preview: (arg) => ({
        total: 1,
        items: [{ imageUrl: '/thumb.png', label: arg || 'step 4', status: 'accepted' }],
      }),
    },
  });
  assert.equal(barState('/reject', previewLookup).preview?.items[0].label, 'step 4');
  assert.equal(barState('/reject s5', previewLookup).preview?.items[0].label, 's5');
});
