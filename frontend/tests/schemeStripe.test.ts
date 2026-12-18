import assert from 'node:assert/strict';
import test from 'node:test';
import { MIN_HUE_GAP, MIN_TAG_BAR, nameHue, schemePalette, stripeBars, stripeHues } from '../src/lib/schemeStripe';

const apart = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

test('a dimension keeps its colour in every scheme that has it, whatever the case', () => {
  const palette = schemePalette([
    ['Content', 'Stance', 'Platform'],
    ['stance', 'Mood'],
    ['  CONTENT ', 'Gesture'],
  ]);
  const first = stripeHues(['Content', 'Stance', 'Platform'], palette);
  const second = stripeHues(['stance', 'Mood'], palette);
  const third = stripeHues(['  CONTENT ', 'Gesture'], palette);
  assert.equal(second[0], first[1]);
  assert.equal(third[0], first[0]);
  // the same names give the same hues in another project too, as long as nothing came too close
  assert.deepEqual(stripeHues(['Content', 'Stance']), stripeHues(['content', 'stance']));
});

test('the first dimension of a project takes the colour of its name', () => {
  const palette = schemePalette([['Content', 'Stance']]);
  assert.equal(palette.get('content'), nameHue('Content'));
});

test('different dimensions of a project stay apart on the colour wheel', () => {
  const names = ['Content', 'Stance', 'Platform', 'Mood', 'Gesture'];
  const palette = schemePalette([names.slice(0, 3), names.slice(2)]);
  const hues = [...palette.values()];
  assert.equal(hues.length, names.length);
  for (let i = 0; i < hues.length; i += 1) {
    for (let j = i + 1; j < hues.length; j += 1) {
      assert.ok(apart(hues[i]!, hues[j]!) >= MIN_HUE_GAP, `${names[i]} and ${names[j]} are ${apart(hues[i]!, hues[j]!)}° apart`);
    }
  }
});

test('a dimension the palette does not know yet keeps away from those it does', () => {
  const palette = schemePalette([['Content', 'Stance']]);
  const [content, fresh] = stripeHues(['Content', 'Brand new'], palette);
  assert.equal(content, palette.get('content'));
  for (const hue of palette.values()) assert.ok(apart(fresh!, hue) >= MIN_HUE_GAP);
});

test('a stripe gives each dimension room for its tags, darkest first', () => {
  const bars = stripeBars([10, 200], [3, 0], 41, 1);
  assert.equal(bars.length, 4);
  assert.deepEqual(bars.map((bar) => bar.hue), [10, 10, 10, 200]);
  assert.deepEqual(bars.map((bar) => bar.shade), [0, 0.5, 1, 0.5]);
  assert.equal(bars[3]!.tag, -1);
  assert.equal(bars[0]!.width * 3, 30);
});

test('a project with many dimensions spreads them as far apart as the wheel allows', () => {
  // as in a project seen in testing, where the seventh name landed 6 degrees from the first
  const names = ['Content', 'Stance', 'Added in 1.5.11', 'ada', 'ff', '123', 'dddd', 'Mood', 'Gesture', 'Type', 'Ad', 'Brand'];
  const palette = schemePalette([names.slice(0, 3), names]);
  const hues = names.map((name) => palette.get(name.toLowerCase())!);
  for (let i = 0; i < hues.length; i += 1) {
    for (let j = i + 1; j < hues.length; j += 1) {
      // each name, as it is settled, is at least min(gap, 180 / names before it) from those before: 16 for the 12th
      assert.ok(apart(hues[i]!, hues[j]!) >= 16, `${names[i]} and ${names[j]} are ${apart(hues[i]!, hues[j]!)}° apart`);
    }
  }
});

test('a stripe too small for its tags shows each dimension as one band of one width', () => {
  // seven dimensions with 18 tags in 26 units: a tag would be about 1 unit wide
  const counts = [3, 2, 1, 4, 5, 3, 0];
  const bars = stripeBars([0, 50, 100, 150, 200, 250, 300], counts, 26, 1);
  assert.ok(20 / 18 < MIN_TAG_BAR);
  assert.equal(bars.length, counts.length);
  const widths = new Set(bars.map((bar) => bar.width.toFixed(6)));
  assert.equal(widths.size, 1);
  assert.deepEqual(bars.map((bar) => bar.tag), [0, 0, 0, 0, 0, 0, -1]);
  // in 14 units, the gaps narrow to a quarter of a band, and the bands still fill the stripe
  const small = stripeBars([0, 50, 100, 150, 200, 250, 300], counts, 14, 1);
  const last = small[small.length - 1]!;
  assert.ok(Math.abs(last.x + last.width - 14) < 1e-9);
  assert.ok(small[1]!.x - small[0]!.width <= 0.5 + 1e-9);
  // with room, the tags show again
  assert.equal(stripeBars([0, 50, 100, 150, 200, 250, 300], counts, 248, 2).length, 3 + 2 + 1 + 4 + 5 + 3 + 1);
});
