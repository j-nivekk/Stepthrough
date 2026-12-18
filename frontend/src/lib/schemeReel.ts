// The reel behind the slot on the run page: a drum that carries the project's coding schemes round its face, in the
// order of the list, as a slot machine's reel carries its symbols. With few schemes the list goes round more than
// once, so the drum always has enough faces to look round. Switching turns the drum to the chosen scheme the short
// way round.

/** The fewest faces a drum has: fewer, and it would look like a box rather than a reel. */
export const REEL_MIN_FACES = 8;
/** From one face to the next, in pixels: a 6px stripe and the space around it. */
export const REEL_PITCH = 8;

export interface ReelShape {
  /** How many schemes the drum carries. */
  count: number;
  /** How many times the list of schemes goes round the drum. */
  repeat: number;
  /** Faces in all: `count * repeat`. */
  faces: number;
  /** Degrees from one face to the next. */
  step: number;
  /** The drum's radius in pixels, so that faces `REEL_PITCH` apart meet. */
  radius: number;
}

export function reelShape(count: number): ReelShape {
  const schemes = Math.max(count, 1);
  const repeat = Math.ceil(REEL_MIN_FACES / schemes);
  const faces = schemes * repeat;
  return { count: schemes, repeat, faces, step: 360 / faces, radius: REEL_PITCH / 2 / Math.tan(Math.PI / faces) };
}

/** The face that is at the front at `angle`. Face `f` carries scheme `f % count`. */
export function frontFace(angle: number, shape: ReelShape): number {
  const face = Math.round(angle / shape.step) % shape.faces;
  return face < 0 ? face + shape.faces : face;
}

/**
 * The angle that brings scheme `index` to the front from `angle`: the nearest face that carries it, either way
 * round. Where both ways are as far (two schemes, say), it turns as the list reads: a scheme further down the list
 * comes up from below, one further up comes down from above.
 */
export function reelTurn(angle: number, index: number, shape: ReelShape): number {
  const period = 360 / shape.repeat;
  const base = index * shape.step;
  const below = base + period * Math.floor((angle - base) / period + 1e-9);
  if (Math.abs(below - angle) < 1e-6) return angle;
  const above = below + period;
  const toBelow = angle - below;
  const toAbove = above - angle;
  if (Math.abs(toBelow - toAbove) < 1e-6) {
    const current = frontFace(angle, shape) % shape.count;
    return index > current ? above : below;
  }
  return toAbove < toBelow ? above : below;
}

/** How long a turn takes: a little longer for each face it passes. */
export function reelDuration(from: number, to: number, shape: ReelShape): number {
  return Math.round(260 + (90 * Math.abs(to - from)) / shape.step);
}
