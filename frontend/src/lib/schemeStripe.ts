// The stripe of a coding scheme: a small band of colour drawn from what the scheme holds, so each scheme looks like
// itself wherever it appears (the run page, the list of schemes, the tasks). One segment per dimension, as wide as its
// tags take, one bar per tag inside it, from dark to light.
//
// Read it as an electrician reads the bands on a resistor: a colour stands for one dimension, whatever scheme it is
// in. A dimension's colour comes from its name (any case; its shorthand plays no part), so schemes that share a
// dimension show it in the same colour, and a copy of a scheme looks like what it copies until it is changed. The hue
// of a name is fixed by the name itself; only where two names of a project would come too close does the later one
// turn further round the wheel, so that within a project one colour means one dimension. Past half a dozen names the
// wheel fills up, and a new name takes the middle of the widest stretch still free.

/** One bar of a stripe, in the stripe's own units (0 to `width`). */
export interface StripeBar {
  x: number;
  width: number;
  /** Hue in degrees. */
  hue: number;
  /** From 0 (the dimension's first tag, darkest) to 1 (its last, lightest). */
  shade: number;
  dimension: number;
  /** The tag's place in its dimension; -1 for a dimension without tags. */
  tag: number;
}

/** The hue each dimension name of a project takes, by `dimensionKey`. */
export type SchemePalette = ReadonlyMap<string, number>;

/** How close, in degrees, two dimensions of a project may come before the later one turns away. */
export const MIN_HUE_GAP = 32;
/** The turn that takes a hue away from one it came too close to: the golden angle, which never lands on itself. */
const HUE_TURN = 137.508;
const MAX_TURNS = 12;

/** A number from 0 to 1 that a text always gives (FNV-1a). */
export function stripeSeed(text: string | null | undefined): number {
  const value = text ?? '';
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x100000000;
}

/** What makes two dimension names the same one: their letters, whatever the case and the spaces around them. */
export function dimensionKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/** The hue a dimension name gives by itself, before it meets the others of its scheme. */
export function nameHue(name: string): number {
  return stripeSeed(dimensionKey(name)) * 360;
}

function hueDistance(a: number, b: number): number {
  const apart = Math.abs(a - b) % 360;
  return apart > 180 ? 360 - apart : apart;
}

/** The middle of the widest stretch of the wheel between `taken` hues: as far from them all as a hue can be. */
function widestGapMiddle(taken: readonly number[]): number {
  const sorted = [...taken].map((hue) => ((hue % 360) + 360) % 360).sort((x, y) => x - y);
  let best = 0;
  let middle = 0;
  sorted.forEach((hue, index) => {
    const next = index + 1 < sorted.length ? sorted[index + 1]! : sorted[0]! + 360;
    if (next - hue > best) {
      best = next - hue;
      middle = (hue + (next - hue) / 2) % 360;
    }
  });
  return middle;
}

/** `hue`, turned round the wheel until it is at least `MIN_HUE_GAP` from each of `taken`. Where the wheel is too full
 *  for that, the middle of its widest free stretch. */
function awayFrom(hue: number, taken: readonly number[]): number {
  let candidate = hue;
  for (let turn = 0; turn < MAX_TURNS; turn += 1) {
    if (taken.every((other) => hueDistance(candidate, other) >= MIN_HUE_GAP)) return candidate;
    candidate = (candidate + HUE_TURN) % 360;
  }
  return widestGapMiddle(taken);
}

/**
 * The palette of a project: a hue for every dimension name in its schemes. The schemes are read in order (the first,
 * which new runs take, first), each name settled where it first appears, away from every name settled before it.
 */
export function schemePalette(schemes: readonly (readonly string[])[]): SchemePalette {
  const palette = new Map<string, number>();
  for (const names of schemes) {
    for (const name of names) {
      const key = dimensionKey(name);
      if (!palette.has(key)) palette.set(key, awayFrom(nameHue(name), [...palette.values()]));
    }
  }
  return palette;
}

/** The hues of a scheme's dimensions: from the palette, and for a name it does not have yet (a dimension just added),
 *  from the name, away from the palette's and the others'. */
export function stripeHues(names: readonly string[], palette?: SchemePalette): number[] {
  const taken = palette ? [...palette.values()] : [];
  const hues: number[] = [];
  for (const name of names) {
    const hue = palette?.get(dimensionKey(name)) ?? awayFrom(nameHue(name), [...taken, ...hues]);
    hues.push(hue);
  }
  return hues;
}

/** Below this width a tag (in the stripe's units, which are pixels), a stripe has no room to show its tags. */
export const MIN_TAG_BAR = 2.5;

/**
 * The bars of a stripe `width` units wide. Each dimension takes room for its tags (a dimension without tags for one),
 * with a `gap` between dimensions; the bars of a dimension's tags touch and step from dark to light. A stripe too
 * small to show its tags (a tag would be narrower than `MIN_TAG_BAR`) shows each dimension as one band, all of one
 * width, as on a resistor; its tag is then 0.
 */
export function stripeBars(hues: readonly number[], tagCounts: readonly number[], width: number, gap = 1): StripeBar[] {
  const count = tagCounts.length;
  if (count === 0 || width <= 0) return [];
  const units = tagCounts.reduce((sum, tags) => sum + Math.max(tags, 1), 0);
  const bands = Math.max(width - gap * (count - 1), count) / units < MIN_TAG_BAR;
  // bands in a very small stripe: the gaps narrow, at most a quarter of a band, so the colours are not lost between them
  const between = bands ? Math.min(gap, width / count / 4) : gap;
  const room = Math.max(width - between * (count - 1), count);
  const bars: StripeBar[] = [];
  let x = 0;
  tagCounts.forEach((tags, dimension) => {
    const hue = hues[dimension] ?? 0;
    const span = bands ? room / count : (room * Math.max(tags, 1)) / units;
    if (tags === 0) {
      bars.push({ x, width: span, hue, shade: 0.5, dimension, tag: -1 });
    } else if (bands) {
      bars.push({ x, width: span, hue, shade: 0.35, dimension, tag: 0 });
    } else {
      const each = span / tags;
      for (let tag = 0; tag < tags; tag += 1) {
        bars.push({ x: x + tag * each, width: each, hue, shade: tags > 1 ? tag / (tags - 1) : 0.35, dimension, tag });
      }
    }
    x += span + between;
  });
  return bars;
}
