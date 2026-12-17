import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPathwayFigure, type PathwayFigureInput } from '../src/lib/pathwayFigure';
import { dimensionsInUse, pathwayTagLines, type PathwayTagSource } from '../src/lib/pathwayTags';
import { defaultPathwayView, pathwayDisplaySummary } from '../src/lib/pathwayView';
import type { CodingDimension, Pathway, PathwayStep } from '../src/types';

const measure = (text: string, size: number) => text.length * size * 0.6;
const dimension = (id: string, name: string, short: string | null, tags: string[]): CodingDimension => ({
  id, name, short_name: short, description: null, multiple: true, column: `tags_${id}`,
  tags: tags.map((tag) => ({ id: `${id}-${tag}`, name: tag, description: tag === 'yes' ? 'to the last second' : null, step_count: 1 })),
});
const post = dimension('post', 'type of post', null, ['reel', 'sponsored']);
const gesture = dimension('gesture', 'what the hand does', 'gesture', ['tap', 'swipe']);
const finished = dimension('finished', 'Did they finish watching?', 'finished', ['yes', 'no']);
const step = (index: number, more: Partial<PathwayStep> = {}): PathwayStep => ({
  step_id: `s${index}`, step_index: index, screen_id: 'screen-01', visit: 1, timestamp_ms: index * 1000, timestamp_tc: '', title: null,
  notes: null, transition_type: 'scroll', time_on_screen_ms: 1000, image_path: 'f.png', image_url: '/f.png', grouped_by: null,
  screen_choice: 'automatic', kind_choice: 'automatic', source_candidate_id: `c${index}`, ...more,
} as PathwayStep);
const source = (tags: Record<string, string[]>, dimensions = [post, gesture, finished]): PathwayTagSource => ({
  dimensions, ofStep: new Map(Object.entries(tags)),
});
const number = (each: PathwayStep) => each.path_step ?? (each.step_index === 0 ? 'start' : String(each.step_index));
const said = (lines: ReturnType<typeof pathwayTagLines>) =>
  lines.map((line) => `${line.steps}|${line.chips.map((chip) => [chip.shorthand, chip.tags.map((tag) => tag.name).join(', ')].filter(Boolean).join(' ')).join('|')}`);

test('tags of every step on a screen need no number; the others follow with the steps they belong to', () => {
  const steps = [step(4), step(5), step(6), step(9)];
  const tags = source({ s4: ['post-reel', 'gesture-tap'], s5: ['post-reel', 'gesture-swipe'], s6: ['post-reel', 'gesture-swipe'], s9: ['post-reel', 'gesture-swipe'] });
  assert.deepEqual(said(pathwayTagLines(steps, tags, 'shorthand', number)), ['|reel', '4|gesture tap', '5–6, 9|gesture swipe']);
});

test('a screen with one step never shows a number, and one without tags shows nothing', () => {
  assert.deepEqual(said(pathwayTagLines([step(4)], source({ s4: ['finished-no', 'post-reel'] }), 'shorthand', number)), ['|reel|finished no']);
  assert.deepEqual(pathwayTagLines([step(4)], source({}), 'shorthand', number), []);
  assert.deepEqual(pathwayTagLines([step(4)], undefined, 'shorthand', number), []);
});

test('with a shorthand the tags of a dimension share a chip, as on the steps; alone, each has its own', () => {
  const tags = source({ s4: ['gesture-swipe', 'gesture-tap', 'finished-yes'] });
  assert.deepEqual(said(pathwayTagLines([step(4)], tags, 'shorthand', number)), ['|gesture tap, swipe|finished yes']);
  assert.deepEqual(said(pathwayTagLines([step(4)], tags, 'names', number)), ['|tap|swipe|yes']);
  assert.deepEqual(pathwayTagLines([step(4)], tags, 'hidden', number), []);
});

test('the opening screen and the steps of a detour do not run on into the next number', () => {
  const opening = [step(0), step(1), step(2), step(3)];
  const tags = source({ s0: ['post-reel'], s1: ['post-reel'], s2: ['post-reel'] });
  assert.deepEqual(said(pathwayTagLines(opening, tags, 'names', number)), ['start, 1–2|reel']);
  const detour = [step(13, { path_step: '13' }), step(14, { path_step: '13a' }), step(15, { path_step: '13b' }), step(16, { path_step: '14' })];
  const some = source({ s13: ['post-reel'], s14: ['post-reel'], s15: ['post-reel'] });
  assert.deepEqual(said(pathwayTagLines(detour, some, 'names', number)), ['13, 13a–b|reel']);
  // counted as the others, they do run on
  assert.deepEqual(said(pathwayTagLines(detour, some, 'names', (each) => String(each.step_index))), ['13–15|reel']);
});

test('only dimensions with a tag on one of the steps are in use', () => {
  const scheme = { dimensions: [post, gesture, finished] };
  assert.deepEqual(dimensionsInUse(scheme, [['finished-yes'], ['post-reel', 'gone']]).map((each) => each.id), ['post', 'finished']);
  assert.deepEqual(dimensionsInUse(scheme, [[]]), []);
});

const steps = [step(1), step(2, { notes: 'a note' })];
const pathway = {
  format: 'stepthrough.pathway/1', detail: 'screens', step_count: 2, screen_count: 1, steps,
  screens: [{ id: 'screen-01', index: 1, title: 'Feed', title_step_id: 's1', kind: 'screen', reached_from: null, image_step_id: 's1',
    time_on_screen_ms: 1000, visits: [{ visit: 1, step_ids: ['s1', 's2'], arrived_ms: 0, time_on_screen_ms: 1000 }] }],
  transitions: [],
} as unknown as Pathway;
const input: PathwayFigureInput = {
  pathway, options: { notes: 'under', caption: true, times: true }, aspect: 390 / 844, title: 'a.mp4', subtitle: '', date: '2026-12-17',
  version: '1.5.8', imageFor: () => '', measure,
};

test('the figure draws the tags between the step numbers and the notes, makes room for them, and explains them', () => {
  const bare = buildPathwayFigure(input);
  assert.ok(!bare.svg.includes('data-tags'));
  assert.ok(!bare.svg.includes('tag of the steps'));
  const tagged = buildPathwayFigure({ ...input, tags: source({ s1: ['post-reel'], s2: ['post-reel', 'finished-yes'] }) });
  assert.equal(tagged.svg.match(/data-tags=""/g)?.length, 2);
  assert.ok(tagged.svg.lastIndexOf('data-tags') < tagged.svg.indexOf(' a note'));
  assert.ok(tagged.height > bare.height);
  const legend = (svg: string) => [...(svg.match(/<g id="legend">([\s\S]*?)<\/g>/)?.[1] ?? '').matchAll(/<text [^>]+>([^<]*)<\/text>/g)].map((match) => match[1]).join(' ');
  assert.match(legend(tagged.svg), /tag of the steps on a screen, with their numbers/);
  // a screen whose steps all have the tag needs no word about numbers
  const all = buildPathwayFigure({ ...input, tags: source({ s1: ['post-reel'], s2: ['post-reel'] }) });
  assert.doesNotMatch(legend(all.svg), /with their numbers/);
  assert.equal(buildPathwayFigure({ ...input, options: { ...input.options, tags: 'hidden' }, tags: source({ s1: ['post-reel'] }) }).height, bare.height);
});

test('long tags stay within the width of the screen and are shown in full; names are escaped', () => {
  const long = 'an unusually long tag & <name> that takes several lines under a narrow phone screen';
  const wide = dimension('wide', 'wide', 'a rather long shorthand', [long]);
  const { svg } = buildPathwayFigure({ ...input, tags: source({ s1: [`wide-${long}`] }, [wide]) });
  const chip = svg.match(/<g data-tags="" transform="translate\(([\d.]+) [\d.]+\)">([\s\S]*?)<\/g>/);
  assert.ok(chip);
  const width = Number(svg.match(/<rect width="([\d.]+)" height="[\d.]+" fill="#f3f3f0"/)?.[1]);
  const lines = [...chip[2].matchAll(/<text [^>]+>([\s\S]*?)<\/text>/g)].map((match) =>
    match[1].replace(/<[^>]+>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'));
  assert.equal(lines.join(' '), `a rather long shorthand ${long}`);
  for (const line of lines) assert.ok(6 + measure(line, 11) <= width, line);
  assert.ok(Number(chip[1]) + Number(chip[2].match(/<rect width="([\d.]+)"/)?.[1]) <= width);
});

test('tags of some steps never wrap back to the left edge, where they would read as tags of all steps', () => {
  const many = { ...pathway, steps: Array.from({ length: 12 }, (_, index) => step(index + 1)), screens: [{ ...pathway.screens[0],
    visits: [{ visit: 1, step_ids: Array.from({ length: 12 }, (_, index) => `s${index + 1}`), arrived_ms: 0, time_on_screen_ms: 1 }] }] } as Pathway;
  const left = (tags: Record<string, string[]>) => {
    const { svg } = buildPathwayFigure({ ...input, pathway: many, tags: source(tags) });
    return [...svg.matchAll(/data-tags="" transform="translate\(([\d.]+) ([\d.]+)\)/g)].map((match) => [Number(match[1]), Number(match[2])]);
  };
  const all = ['post-reel', 'post-sponsored', 'gesture-tap', 'finished-yes'];
  const one = left({ s6: all });
  assert.ok(new Set(one.map(([, top]) => top)).size > 1, 'they take more than one line');
  assert.equal(Math.min(...one.map(([x]) => x)), one[0][0]);
  assert.ok(one[0][0] > 0);
  // a long list of numbers has a line of its own, with the tags indented below it
  const scattered = left({ s1: all, s3: all, s5: all, s7: all, s9: all, s11: all });
  assert.ok(scattered.every(([x]) => x >= 12));
  assert.ok(scattered[0][1] > one[0][1]);
});

test('on the page a tag names its dimension and says what it means; a file has no such tooltips', () => {
  const tags = source({ s1: ['finished-yes'], s2: ['finished-yes'] });
  assert.match(buildPathwayFigure({ ...input, tags, peek: true }).svg, /<title>Did they finish watching\?: yes\nto the last second<\/title>/);
  const file = buildPathwayFigure({ ...input, tags });
  assert.ok(!file.svg.includes('Did they finish'));
  assert.equal(file.height, buildPathwayFigure({ ...input, tags, peek: true }).height);
});

test('the display button says when tags are shown differently, only on a pathway that has some', () => {
  const use = { shorthand: true, dimensions: ['a', 'b'] };
  assert.equal(pathwayDisplaySummary(defaultPathwayView, false, use), 'default');
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, tags: 'names' }, false, use), 'tags without shorthand');
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, tags: 'names' }, false, { ...use, shorthand: false }), 'default');
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, tags: 'hidden' }, false, use), 'no tags');
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, hiddenDimensions: ['a'] }, false, use), 'some tags left out');
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, hiddenDimensions: ['a', 'b'] }, false, use), 'no tags');
  assert.equal(pathwayDisplaySummary({ ...defaultPathwayView, hiddenDimensions: ['elsewhere'], tags: 'hidden' }, false), 'default');
});
