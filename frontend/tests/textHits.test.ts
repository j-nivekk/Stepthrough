import assert from 'node:assert/strict';
import test from 'node:test';
import { findText, indexRunText } from '../src/lib/textHits';
import type { RunStepText, RunText, RunTextDetail, RunTextLine } from '../src/types';

const summary: RunText = { waiting: 0, read: 0, failed: 0, earlier: 0, problem: null };
const unit = () => 1;
const wideCaps = (ch: string) => (ch === ch.toUpperCase() && ch !== ch.toLowerCase() ? 2 : 1);

function runWith(steps: Array<Partial<RunStepText> & { candidate_id: string }>): RunTextDetail {
  return {
    summary,
    steps: steps.map((step) => ({
      state: 'read',
      text: null,
      width: 640,
      height: 360,
      lines: [],
      ...step,
    })),
  };
}

function linesStep(candidate_id: string, lines: RunTextLine[], width = 640, height = 360): RunStepText {
  return {
    candidate_id,
    state: 'read',
    text: lines.map((line) => line[0]).join(' '),
    width,
    height,
    lines,
  };
}

test('steps with every word are found, and nothing looked for or no index returns null', () => {
  const detail = runWith([
    { candidate_id: 'c0', text: 'Accept all cookies', width: null, height: null },
    { candidate_id: 'c1', text: 'All settings', width: null, height: null },
    { candidate_id: 'c2', text: null, width: null, height: null },
    { candidate_id: 'c3', text: 'cookies: accept them all', width: null, height: null },
  ]);
  const index = indexRunText('r1', detail);
  assert.deepEqual([...(findText(index, 'ALL accept', unit)?.steps.keys() ?? [])], ['c0', 'c3']);
  assert.deepEqual([...(findText(index, '"accept all"', unit)?.steps.keys() ?? [])], ['c0']);
  assert.deepEqual([...(findText(index, 'setting', unit)?.steps.keys() ?? [])], ['c1']);
  assert.deepEqual([...(findText(index, 'nowhere', unit)?.steps.keys() ?? [])], []);
  assert.equal(findText(index, '  ', unit), null);
  assert.equal(findText(undefined, 'a', unit), null);
});

test('a word in the middle of a line gives the expected box', () => {
  // 14 chars, x=100, y=40, w=200, h=20 -> margin=4.8, inner=190.4 (13.6 per char)
  // "efgh" is offsets 5..9 -> left=104.8+68=172.8 (172), right=104.8+122.4=227.2 (228), w=56
  const index = indexRunText('r1', runWith([linesStep('c0', [['abcd efgh ijkl', 100, 40, 200, 20]])]));
  const found = findText(index, 'efgh', unit);
  assert.equal(found?.runId, 'r1');
  assert.equal(found?.query, 'efgh');
  assert.deepEqual(found?.steps.get('c0'), {
    count: 1,
    width: 640,
    height: 360,
    path: 'M172 40h56v20h-56z',
  });
});

test('capitals and accents keep the box in the right place', () => {
  // "Réglages" with wideCaps: R=2, rest=1 -> total 9; "glages" is 3..9 of 9
  // x=10, y=20, w=100, h=20 -> margin=4.8, inner=90.4 -> left=14.8+30.133=44.933 (44), right=105.2 (106), w=62
  const index = indexRunText(
    'r1',
    runWith([
      linesStep('c0', [['Réglages', 10, 20, 100, 20]]),
      linesStep('c1', [['a\u00C9b', 10, 20, 70, 20]]),
      linesStep('c2', [['aE\u0301b', 10, 20, 70, 20]]),
    ]),
  );

  assert.equal(findText(index, 'glages', wideCaps)?.steps.get('c0')?.path, 'M44 20h62v20h-62z');
  // Precomposed É and decomposed E + combining acute place the following letter identically
  const preUnit = findText(index, 'b', unit)?.steps.get('c1');
  const decUnit = findText(index, 'b', unit)?.steps.get('c2');
  assert.deepEqual(decUnit, preUnit);

  const preCaps = findText(index, 'b', wideCaps)?.steps.get('c1');
  const decCaps = findText(index, 'b', wideCaps)?.steps.get('c2');
  assert.deepEqual(decCaps, preCaps);
  assert.notEqual(preCaps?.path, preUnit?.path);
});

test('a phrase over two lines gives one hit with two boxes', () => {
  const index = indexRunText(
    'r1',
    runWith([
      linesStep('c0', [
        ['Accept', 10, 20, 80, 20],
        ['all cookies', 10, 50, 120, 20],
      ]),
    ]),
  );
  const hit = findText(index, '"accept all"', unit)?.steps.get('c0');
  assert.equal(hit?.count, 1);
  // Line 0: whole 6 of 6 -> margin 4.8, inner 70.4 -> left=14.8(14), right=85.2(86), w=72
  // Line 1: 0..3 of 11 -> margin 4.8, inner 110.4 -> left=14.8(14), right=14.8+30.109=44.909(45), w=31
  assert.equal(hit?.path, 'M14 20h72v20h-72zM14 50h31v20h-31z');
});

test('overlapping words count once while touching words stay separate', () => {
  const index = indexRunText(
    'r1',
    runWith([
      linesStep('c0', [['Settings', 10, 20, 100, 20]]),
      linesStep('c1', [['setup', 10, 20, 100, 20]]),
    ]),
  );
  assert.equal(findText(index, 'set settings', unit)?.steps.get('c0')?.count, 1);
  assert.equal(findText(index, 'set up', unit)?.steps.get('c1')?.count, 2);
});

test('a step without lines has a count and no path', () => {
  const index = indexRunText(
    'r1',
    runWith([{ candidate_id: 'c0', state: 'earlier', text: 'Cookie settings and cookie notice', width: null, height: null, lines: [] }]),
  );
  assert.deepEqual(findText(index, 'cookie', unit)?.steps.get('c0'), {
    count: 2,
    width: 0,
    height: 0,
    path: '',
  });
});

test('right-to-left lines mark the whole line', () => {
  const index = indexRunText(
    'r1',
    runWith([
      linesStep('he', [['שלום עולם', 20, 30, 120, 22]]),
      linesStep('ar', [['مرحبا بالعالم', 20, 30, 140, 22]]),
      linesStep('pf', [['\uFB50\uFE8D test', 20, 30, 110, 22]]),
    ]),
  );
  assert.equal(findText(index, 'שלום', unit)?.steps.get('he')?.path, 'M20 30h120v22h-120z');
  assert.equal(findText(index, 'مرحبا', unit)?.steps.get('ar')?.path, 'M20 30h140v22h-140z');
  assert.equal(findText(index, 'test', unit)?.steps.get('pf')?.path, 'M20 30h110v22h-110z');
});

test('a box much wider than its text is marked whole, as a search field with a word in it', () => {
  const narrow = () => 0.4;
  // 16 letters of 0.4 em are 6.4 em: in type as high as the box at most 6.4 * 63 * 1.1 = 443 px, and there are 518
  const field = indexRunText('r1', runWith([linesStep('c0', [['create a project', 753, 820, 548, 63]], 3142, 2262)]));
  assert.equal(findText(field, 'project', narrow)?.steps.get('c0')?.path, 'M753 820h548v63h-548z');
  const text = indexRunText('r1', runWith([linesStep('c0', [['create a project', 753, 820, 300, 63]], 3142, 2262)]));
  assert.equal(findText(text, 'project', narrow)?.steps.get('c0')?.path, 'M919 820h119v63h-119z');
});

test('a line that folds to nothing between two others is left out', () => {
  const index = indexRunText(
    'r1',
    runWith([
      linesStep('c0', [
        ['Accept', 10, 20, 80, 20],
        ['   \u0301  ', 10, 45, 50, 20],
        ['all', 10, 70, 50, 20],
      ]),
    ]),
  );
  const hit = findText(index, '"accept all"', unit)?.steps.get('c0');
  assert.equal(hit?.count, 1);
  // Two boxes on y=20 and y=70, none on y=45
  assert.match(hit?.path ?? '', /^M\d+ 20h\d+v20h-\d+zM\d+ 70h\d+v20h-\d+z$/);
});

test('every key of a growing word gives the same as a fresh index', () => {
  const detail = runWith([
    linesStep('c0', [
      ['Open Réglages', 12, 18, 160, 22],
      ['Privacy Settings', 12, 50, 180, 22],
    ]),
    linesStep('c1', [['Set your settings here', 20, 80, 220, 20]]),
  ]);
  const reused = indexRunText('r1', detail);
  const word = 'settings';
  for (let len = 1; len <= word.length; len++) {
    const query = word.slice(0, len);
    const fresh = indexRunText('r1', detail);
    assert.deepEqual(findText(reused, query, wideCaps), findText(fresh, query, wideCaps));
  }
});

test('context-dependent folding mismatch marks the whole line', () => {
  // Greek final sigma folds to ς in the whole line, but letter-by-letter Σ folds to σ.
  const index = indexRunText('r1', runWith([linesStep('c0', [['ΟΔΟΣ', 15, 25, 90, 20]])]));
  const hit = findText(index, 'οδος', unit)?.steps.get('c0');
  assert.equal(hit?.count, 1);
  assert.equal(hit?.path, 'M15 25h90v20h-90z');
});
