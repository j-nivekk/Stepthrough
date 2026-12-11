// Canvas rendering engine for the six start-screen ASCII backdrops:
//   fields · cards · trails · strips · scan · topo
// Pure 7-bit ASCII rendered in Maple Mono at a calm stepped cadence (~10.5 fps), using Stepthrough's own
// light/dark palette tokens and an isotropic rounded-box signed distance field so characters dissolve
// smoothly around the floating UI without needing opaque cards.
//
// Performance architecture:
//   - Precomputed clearance grid (`clGrid`) caches the isotropic rounded-box SDF + corner chrome mask
//     across the viewport, rebuilt only when viewport/safe-zone/corners change (zero Math.hypot per frame).
//   - Zero-allocation `GlyphBatcher` groups glyphs by (colorId, quantized alpha) in reusable typed arrays,
//     cutting `ctx.fillStyle` CSS parses from ~10,000/frame to ~20-50/frame with zero per-frame strings.
//   - Separable 1D trig identities in `fields` and `topo`, a 256-entry `EXP_LUT` + bounding-box culling in
//     `topo`, and active bounding-box diffusion in `fields` keep full-viewport frames well under 1-2 ms.
//   - Simulation state persists in a module singleton so LoginScreen -> EntryScreen transitions glide smoothly.

import type { BackdropScene } from './entryBackdrop';

export interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SafeZoneTargets {
  /** Primary centered UI block (.account-gate or .entry-stage). */
  content: RectBox | null;
  /** Corner chrome blocks (.stage-pill, .app-watermark-shell) to gently feather clear. */
  corners: RectBox[];
}

type Rgb = readonly [number, number, number];

interface Palette {
  bg: string;
  ink: Rgb;
  green: Rgb;
  blue: Rgb;
  amber: Rgb;
  orange: Rgb;
  red: Rgb;
  boost: number;
  /** Solid rgb() strings for each of the 12 color slots (used to bake the glyph sprite atlas). */
  solidColors: string[];
  /** Pre-interned CSS rgba() strings indexed by colorId * ALPHA_LEVELS + alphaBucket. */
  styles: string[];
}

interface SafeBox {
  cx: number;
  cy: number;
  hw: number;
  hh: number;
}

interface CornerGridBox {
  c0: number;
  c1: number;
  r0: number;
  r1: number;
}

interface PointerState {
  x: number;
  y: number;
  col: number;
  row: number;
  active: boolean;
  lastTime: number;
  vel: number;
  stillTicks: number;
  movedThisTick: boolean;
}

// ── Static lookup tables (zero runtime string/array allocations) ───────────

const ALPHA_LEVELS = 16; // quantized alpha buckets (1..15 visible, 0 skipped)
const COLOR_INK = 0;
const COLOR_GREEN = 1;
const COLOR_BLUE = 2;
const COLOR_ORANGE = 3;
const VEL_COLOR_BASE = 4; // 8 smooth velocity gradient stops (ids 4..11)
const VEL_STOPS = 8;
const COLOR_COUNT = VEL_COLOR_BASE + VEL_STOPS; // 12 total color slots
const BUCKET_COUNT = COLOR_COUNT * ALPHA_LEVELS; // 192 pre-interned styles

/** Pre-interned single-character ASCII strings (codes 0..127) so fillText never allocates strings. */
const ASCII_CHAR: string[] = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i));

/** Precomputed exp(-x) lookup table for x in [0, 7] (topo Gaussian contours). */
const EXP_MAX = 7;
const EXP_STEPS = 256;
const EXP_SCALE = (EXP_STEPS - 1) / EXP_MAX;
const EXP_LUT = new Float32Array(EXP_STEPS);
for (let i = 0; i < EXP_STEPS; i++) {
  EXP_LUT[i] = Math.exp(-((i / (EXP_STEPS - 1)) * EXP_MAX));
}

function fastExpNeg(x: number): number {
  if (x <= 0) return 1;
  if (x >= EXP_MAX) return 0;
  return EXP_LUT[(x * EXP_SCALE + 0.5) | 0];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function lerpRgbTuple(c1: Rgb, c2: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(lerp(c1[0], c2[0], k)),
    Math.round(lerp(c1[1], c2[1], k)),
    Math.round(lerp(c1[2], c2[2], k)),
  ];
}

function velocityRgb(v: number, blue: Rgb, green: Rgb, amber: Rgb, orange: Rgb, red: Rgb): Rgb {
  if (v < 0.34) return lerpRgbTuple(blue, green, v / 0.34);
  if (v < 0.66) return lerpRgbTuple(amber, orange, (v - 0.34) / 0.32);
  return lerpRgbTuple(orange, red, (v - 0.66) / 0.34);
}

function buildPalette(base: Omit<Palette, 'styles' | 'solidColors'>): Palette {
  const colors: Rgb[] = [base.ink, base.green, base.blue, base.orange];
  for (let s = 0; s < VEL_STOPS; s++) {
    const v = s / (VEL_STOPS - 1);
    colors.push(velocityRgb(v, base.blue, base.green, base.amber, base.orange, base.red));
  }
  const solidColors: string[] = new Array(COLOR_COUNT);
  const styles: string[] = new Array(BUCKET_COUNT);
  for (let ci = 0; ci < COLOR_COUNT; ci++) {
    const [r, g, b] = colors[ci];
    solidColors[ci] = `rgb(${r},${g},${b})`;
    for (let ai = 0; ai < ALPHA_LEVELS; ai++) {
      const a = ai / (ALPHA_LEVELS - 1);
      styles[ci * ALPHA_LEVELS + ai] = `rgba(${r},${g},${b},${a.toFixed(3)})`;
    }
  }
  return { ...base, solidColors, styles };
}

const LIGHT_PALETTE = buildPalette({
  bg: '#f4f4f4',
  ink: [0, 0, 0],
  green: [72, 175, 124],
  blue: [44, 95, 138],
  amber: [178, 122, 36],
  orange: [209, 109, 56],
  red: [182, 66, 56],
  boost: 1.0,
});

const DARK_PALETTE = buildPalette({
  bg: '#171718',
  ink: [242, 240, 236],
  green: [82, 190, 137],
  blue: [106, 168, 216],
  amber: [223, 155, 61],
  orange: [224, 128, 60],
  red: [228, 104, 94],
  boost: 1.12,
});

function velocityColorId(v: number): number {
  const stop = Math.max(0, Math.min(VEL_STOPS - 1, Math.round(v * (VEL_STOPS - 1))));
  return VEL_COLOR_BASE + stop;
}

const CARD_SCREENS = [
  ['===  ', ':: --', ':: --'],
  ['< sam', ' --  ', '  -- '],
  ['+---+', '|:::|', '+---+'],
  ['-- o ', '-- . ', '-- o '],
  ['[===]', '.....', '-----'],
  ['=   =', '|- -|', '-----'],
] as const;

const CARD_BLUR_LINES = ['/////', ':::::', '~~~~~', '\\\\\\'] as const;
const CARD_TOP = '+-----+';
const FRAME_GLYPHS = ['=== ', '::. ', '--- ', '[o] ', '..: ', '==. ', '- - ', '::= '] as const;
const FIELDS_MED_CODES = [58, 126, 61, 43, 94] as const; // ':', '~', '=', '+', '^'
const FIELDS_SLOW_CODES = [46, 58, 45, 126, 43] as const; // '.', ':', '-', '~', '+'
const DIR_FAST_CODES = [61, 47, 124, 92] as const; // '=', '/', '|', '\'
const DIR_MED_CODES = [45, 47, 58, 92] as const; // '-', '/', ':', '\'

const SCAN_VOCAB: ReadonlyArray<{ w: string; k: number }> = [
  { w: 'dwell', k: COLOR_GREEN },
  { w: 'step', k: COLOR_GREEN },
  { w: 'settle', k: COLOR_GREEN },
  { w: 'still', k: COLOR_GREEN },
  { w: 'mark', k: COLOR_GREEN },
  { w: 'screen', k: COLOR_GREEN },
  { w: 'frame', k: COLOR_GREEN },
  { w: 'pathway', k: COLOR_GREEN },
  { w: 'review', k: COLOR_GREEN },
  { w: 'accept', k: COLOR_GREEN },
  { w: 'export', k: COLOR_GREEN },
  { w: 'quiet', k: COLOR_GREEN },
  { w: 'feed', k: COLOR_GREEN },
  { w: 'path', k: COLOR_GREEN },
  { w: 'text', k: COLOR_GREEN },
  { w: 'note', k: COLOR_GREEN },
  { w: 'focus', k: COLOR_GREEN },
  { w: 'header', k: COLOR_GREEN },
  { w: 'list', k: COLOR_GREEN },
  { w: 'home', k: COLOR_GREEN },
  { w: 'search', k: COLOR_GREEN },
  { w: 'ocr', k: COLOR_GREEN },
  { w: '0.6s', k: COLOR_GREEN },
  { w: '00:14', k: COLOR_GREEN },
  { w: '15fps', k: COLOR_GREEN },
  { w: 'scroll', k: COLOR_BLUE },
  { w: 'return', k: COLOR_BLUE },
  { w: 'back', k: COLOR_BLUE },
  { w: 'revisit', k: COLOR_BLUE },
  { w: 'timeline', k: COLOR_BLUE },
  { w: 'merge', k: COLOR_BLUE },
  { w: 'zoom', k: COLOR_BLUE },
  { w: 'link', k: COLOR_BLUE },
  { w: 'p.04', k: COLOR_BLUE },
  { w: 'svg', k: COLOR_BLUE },
  { w: 'modal', k: COLOR_ORANGE },
  { w: 'branch', k: COLOR_ORANGE },
  { w: 'shift', k: COLOR_ORANGE },
  { w: 'tap', k: COLOR_ORANGE },
  { w: 'swipe', k: COLOR_ORANGE },
  { w: 'toast', k: COLOR_ORANGE },
  { w: 'sheet', k: COLOR_ORANGE },
  { w: 'dialog', k: COLOR_ORANGE },
  { w: 'run#2', k: COLOR_ORANGE },
];

function hash2d(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

const SCAN_SCRAMBLE = '.:/+-~%#=';
const CH_DOT = 46; // '.'
const CH_COLON = 58; // ':'
const CH_DASH = 45; // '-'
const CH_EQ = 61; // '='
const CH_PIPE = 124; // '|'
const CH_PLUS = 43; // '+'
const CH_TILDE = 126; // '~'
const CH_SLASH = 47; // '/'
const CH_STAR = 42; // '*'
const CH_APOS = 39; // '\''
const CH_O = 111; // 'o'

function quantizeDir(dx: number, dy: number): number {
  const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 180;
  if (deg < 22.5 || deg >= 157.5) return 0;
  if (deg < 67.5) return 3;
  if (deg < 112.5) return 2;
  return 1;
}

// ── Pre-rasterized GPU glyph sprite atlas (12 color rows x 95 ASCII chars) ──

const ATLAS_FIRST_CHAR = 32;
const ATLAS_CHAR_COUNT = 95; // printable ASCII 32..126
const ATLAS_PAD_X = 1;
const ATLAS_PAD_Y = 2;
const ATLAS_FONT = '12px "Maple Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

interface GlyphAtlas {
  canvas: HTMLCanvasElement;
  key: string;
  slotW: number;
  slotH: number;
  srcW: number;
  srcH: number;
}

function createGlyphAtlas(p: Palette, dark: boolean, dpr: number, cellW: number, cellH: number, fontGen: number): GlyphAtlas | null {
  if (typeof document === 'undefined') return null;
  const slotW = Math.ceil(cellW) + ATLAS_PAD_X * 2;
  const slotH = Math.ceil(cellH) + ATLAS_PAD_Y * 2;
  const srcW = Math.round(slotW * dpr);
  const srcH = Math.round(slotH * dpr);
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_CHAR_COUNT * srcW;
  canvas.height = COLOR_COUNT * srcH;
  const actx = canvas.getContext('2d');
  if (!actx) return null;

  actx.setTransform(dpr, 0, 0, dpr, 0, 0);
  actx.font = ATLAS_FONT;
  actx.textBaseline = 'top';
  for (let ci = 0; ci < COLOR_COUNT; ci++) {
    actx.fillStyle = p.solidColors[ci];
    const y = ci * slotH + ATLAS_PAD_Y;
    for (let k = 0; k < ATLAS_CHAR_COUNT; k++) {
      actx.fillText(ASCII_CHAR[ATLAS_FIRST_CHAR + k], k * slotW + ATLAS_PAD_X, y);
    }
  }
  return {
    canvas,
    key: `${dark ? 1 : 0}:${dpr}:${slotW}:${slotH}:${fontGen}`,
    slotW,
    slotH,
    srcW,
    srcH,
  };
}

// ── Zero-allocation batched glyph renderer ────────────────────────────────

/** Reusable typed-array intrusive linked-list batcher grouping glyphs by (colorId, alphaBucket).
 *  Eliminates per-frame object/string allocations, batches state changes, and blits from a single
 *  GPU-resident glyph atlas in browsers (falling back to ctx.fillText in headless/test contexts). */
class GlyphBatcher {
  private cap = 4096;
  private count = 0;
  private xs = new Float32Array(this.cap);
  private ys = new Float32Array(this.cap);
  private codes = new Uint8Array(this.cap);
  private next = new Int32Array(this.cap);
  private heads = new Int32Array(BUCKET_COUNT);

  constructor() {
    this.heads.fill(-1);
  }

  reset(): void {
    this.count = 0;
    this.heads.fill(-1);
  }

  private grow(): void {
    const nextCap = this.cap * 2;
    const xs = new Float32Array(nextCap);
    const ys = new Float32Array(nextCap);
    const codes = new Uint8Array(nextCap);
    const next = new Int32Array(nextCap);
    xs.set(this.xs);
    ys.set(this.ys);
    codes.set(this.codes);
    next.set(this.next);
    this.xs = xs;
    this.ys = ys;
    this.codes = codes;
    this.next = next;
    this.cap = nextCap;
  }

  push(code: number, x: number, y: number, colorId: number, alpha: number): void {
    if (alpha <= 0.014) return;
    const ai = Math.min(ALPHA_LEVELS - 1, Math.round(alpha * (ALPHA_LEVELS - 1)));
    if (ai <= 0) return;
    const idx = this.count;
    if (idx >= this.cap) this.grow();
    const bucket = colorId * ALPHA_LEVELS + ai;
    this.xs[idx] = x;
    this.ys[idx] = y;
    this.codes[idx] = code;
    this.next[idx] = this.heads[bucket];
    this.heads[bucket] = idx;
    this.count = idx + 1;
  }

  flush(ctx: CanvasRenderingContext2D, p: Palette, atlas: GlyphAtlas | null): void {
    if (this.count === 0) return;
    const { heads, next, xs, ys, codes } = this;

    if (atlas && typeof ctx.drawImage === 'function') {
      const { canvas: img, slotW, slotH, srcW, srcH } = atlas;
      for (let b = 0; b < BUCKET_COUNT; b++) {
        let i = heads[b];
        if (i === -1) continue;
        const ci = (b / ALPHA_LEVELS) | 0;
        const ai = b - ci * ALPHA_LEVELS;
        const sy = ci * srcH;
        ctx.globalAlpha = ai / (ALPHA_LEVELS - 1);
        while (i !== -1) {
          const sx = (codes[i] - ATLAS_FIRST_CHAR) * srcW;
          ctx.drawImage(img, sx, sy, srcW, srcH, xs[i] - ATLAS_PAD_X, ys[i] - ATLAS_PAD_Y, slotW, slotH);
          i = next[i];
        }
        heads[b] = -1;
      }
      ctx.globalAlpha = 1;
      this.count = 0;
      return;
    }

    const styles = p.styles;
    for (let b = 0; b < BUCKET_COUNT; b++) {
      let i = heads[b];
      if (i === -1) continue;
      ctx.fillStyle = styles[b];
      while (i !== -1) {
        ctx.fillText(ASCII_CHAR[codes[i]], xs[i], ys[i]);
        i = next[i];
      }
      heads[b] = -1;
    }
    this.count = 0;
  }
}

// ── Per-scene simulation containers ───────────────────────────────────────

interface FieldCapture {
  c: number;
  r: number;
  id: number;
  age: number;
  maxAge: number;
}

interface FieldsSim {
  cols: number;
  rows: number;
  energy: Float32Array;
  nextEnergy: Float32Array;
  velField: Float32Array;
  nextVel: Float32Array;
  trail: Float32Array;
  dirField: Uint8Array;
  armed: Uint8Array;
  /** Active dirty bounding box so diffusion skips calm regions of large monitors. */
  actC0: number;
  actC1: number;
  actR0: number;
  actR1: number;
  captures: FieldCapture[];
  stepSeq: number;
  autoCooldown: number;
}

interface CardItem {
  c: number;
  r: number;
  mode: 'idle' | 'motion' | 'settled';
  timer: number;
  screenIdx: number;
  stepNum: number;
}

interface CardsSim {
  cards: CardItem[];
  builtKey: string;
}

interface TrailMilestone {
  c: number;
  r: number;
  id: number;
  kind: 'main' | 'branch' | 'return' | 'cursor';
  age: number;
  maxAge: number;
}

interface TrailWalker {
  c: number;
  r: number;
  angle: number;
  foot: 0 | 1;
  stride: number;
  pause: number;
  kind: 'main' | 'branch' | 'return';
  lastMilestone: TrailMilestone | null;
  returnTarget: TrailMilestone | null;
}

interface TrailPrint {
  c: number;
  r: number;
  greenFoot: boolean;
  kind: 'main' | 'branch' | 'return';
  age: number;
  maxAge: number;
}

interface TrailLink {
  c0: number;
  r0: number;
  c1: number;
  r1: number;
  kind: 'main' | 'branch' | 'return' | 'cursor';
  age: number;
  maxAge: number;
}

interface TrailsSim {
  walkers: TrailWalker[];
  prints: TrailPrint[];
  milestones: TrailMilestone[];
  links: TrailLink[];
  stepSeq: number;
  initKey: string;
}

interface StripLane {
  row: number;
  offset: number;
  baseSpeed: number;
  speed: number;
}

interface StripsSim {
  lanes: StripLane[];
  builtKey: string;
}

interface ScanSlot {
  c: number;
  r: number;
  word: string;
  kind: number;
  /** Dormant typographic placeholder variant (0..3) so rows vary organically. */
  style: number;
  restAlpha: number;
  holdMax: number;
  progress: number;
  hold: number;
}

interface ScanBand {
  col: number;
  speed: number;
  r0: number;
  r1: number;
}

interface ScanSim {
  slots: ScanSlot[];
  bands: ScanBand[];
  builtKey: string;
}

interface TopoHill {
  nx: number;
  ny: number;
  vx: number;
  vy: number;
  amp: number;
  curAmp: number;
  r: number;
  sec: number;
}

interface TopoSim {
  hills: TopoHill[];
  cursorHill: { col: number; row: number; amp: number; dwellSec: number };
  wake: Array<{ col: number; row: number; age: number; maxAge: number }>;
}

export class EntryBackdropEngine {
  cols = 80;
  rows = 30;
  width = 800;
  height = 500;
  cellW = 7.4;
  cellH = 14.5;
  tick = 0;

  private safe: SafeBox = { cx: 40, cy: 15, hw: 18, hh: 6 };
  private targetSafe: SafeBox = { cx: 40, cy: 15, hw: 18, hh: 6 };
  private hasSafeTarget = false;
  private corners: CornerGridBox[] = [];

  /** Cached per-cell smooth clearance (0 inside UI -> 1 outside), rebuilt only when safe/corners/size change. */
  private clGrid = new Float32Array(0);
  private clDirty = true;

  /** Reusable 1D trig scratch buffers for separable wave math (allocated only on resize). */
  private sinC1 = new Float32Array(0);
  private cosC1 = new Float32Array(0);
  private sinC2 = new Float32Array(0);
  private cosC2 = new Float32Array(0);
  private sinR1 = new Float32Array(0);
  private cosR1 = new Float32Array(0);
  private sinR2 = new Float32Array(0);
  private cosR2 = new Float32Array(0);
  private topoHx = new Float32Array(8);
  private topoHy = new Float32Array(8);
  private topoInvR2 = new Float32Array(8);
  private topoMaxR = new Float32Array(8);

  private batcher = new GlyphBatcher();
  private dpr = 1;
  private fontGen = 0;
  private atlas: GlyphAtlas | null = null;

  private pointer: PointerState = {
    x: 0,
    y: 0,
    col: -99,
    row: -99,
    active: false,
    lastTime: 0,
    vel: 0,
    stillTicks: 0,
    movedThisTick: false,
  };

  private fields: FieldsSim | null = null;
  private cards: CardsSim = { cards: [], builtKey: '' };
  private trails: TrailsSim = { walkers: [], prints: [], milestones: [], links: [], stepSeq: 1, initKey: '' };
  private strips: StripsSim = { lanes: [], builtKey: '' };
  private scan: ScanSim = { slots: [], bands: [], builtKey: '' };
  private topo: TopoSim = {
    hills: [
      { nx: 0.14, ny: 0.24, vx: 0.0017, vy: 0.0011, amp: 0.92, curAmp: 0.92, r: 0.14, sec: 1.4 },
      { nx: 0.86, ny: 0.26, vx: -0.0015, vy: 0.0014, amp: 0.88, curAmp: 0.88, r: 0.13, sec: 0.9 },
      { nx: 0.16, ny: 0.78, vx: 0.0015, vy: -0.0012, amp: 0.88, curAmp: 0.88, r: 0.14, sec: 2.1 },
      { nx: 0.84, ny: 0.76, vx: -0.0016, vy: -0.0013, amp: 0.9, curAmp: 0.9, r: 0.14, sec: 1.2 },
      { nx: 0.5, ny: 0.14, vx: 0.0014, vy: 0.0007, amp: 0.84, curAmp: 0.84, r: 0.12, sec: 0.7 },
      { nx: 0.5, ny: 0.88, vx: -0.0013, vy: -0.0007, amp: 0.84, curAmp: 0.84, r: 0.12, sec: 1.8 },
    ],
    cursorHill: { col: 0, row: 0, amp: 0, dwellSec: 0 },
    wake: [],
  };

  /** Sync viewport geometry and measured Maple Mono cell metrics. */
  setViewport(width: number, height: number, cellW: number, dpr = 1): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.cellW = Math.max(6.8, cellW);
    this.cellH = 14.5;
    this.dpr = Math.max(1, Math.min(2, dpr));
    const nextCols = Math.max(20, Math.floor(this.width / this.cellW));
    const nextRows = Math.max(12, Math.floor(this.height / this.cellH));
    if (nextCols !== this.cols || nextRows !== this.rows || this.clGrid.length !== nextCols * nextRows) {
      this.cols = nextCols;
      this.rows = nextRows;
      this.clGrid = new Float32Array(nextCols * nextRows);
      this.sinC1 = new Float32Array(nextCols);
      this.cosC1 = new Float32Array(nextCols);
      this.sinC2 = new Float32Array(nextCols);
      this.cosC2 = new Float32Array(nextCols);
      this.sinR1 = new Float32Array(nextRows);
      this.cosR1 = new Float32Array(nextRows);
      this.sinR2 = new Float32Array(nextRows);
      this.cosR2 = new Float32Array(nextRows);
      this.clDirty = true;
      this.cards.builtKey = '';
      this.strips.builtKey = '';
      this.scan.builtKey = '';
    }
  }

  /** Rebake glyph atlas after web fonts finish loading. */
  invalidateFont(): void {
    this.fontGen++;
    this.atlas = null;
  }

  private getAtlas(p: Palette, dark: boolean): GlyphAtlas | null {
    const slotW = Math.ceil(this.cellW) + ATLAS_PAD_X * 2;
    const slotH = Math.ceil(this.cellH) + ATLAS_PAD_Y * 2;
    const key = `${dark ? 1 : 0}:${this.dpr}:${slotW}:${slotH}:${this.fontGen}`;
    if (this.atlas && this.atlas.key === key) return this.atlas;
    this.atlas = createGlyphAtlas(p, dark, this.dpr, this.cellW, this.cellH, this.fontGen);
    return this.atlas;
  }

  /** Update the centered UI safe zone and corner chrome exclusion boxes. */
  setSafeZones(targets: SafeZoneTargets, immediate = false): void {
    if (targets.content && targets.content.width > 0 && targets.content.height > 0) {
      const c = targets.content;
      const next: SafeBox = {
        cx: (c.left + c.width * 0.5) / this.cellW,
        cy: (c.top + c.height * 0.5) / this.cellH,
        hw: (c.width * 0.5) / this.cellW + 1.8,
        hh: (c.height * 0.5) / this.cellH + 1.0,
      };
      this.targetSafe = next;
      if (immediate || !this.hasSafeTarget) {
        this.safe = { ...next };
        this.hasSafeTarget = true;
        this.clDirty = true;
      }
    } else if (!this.hasSafeTarget) {
      this.targetSafe = { cx: this.cols * 0.5, cy: this.rows * 0.5, hw: 18, hh: 6 };
      this.safe = { ...this.targetSafe };
      this.hasSafeTarget = true;
      this.clDirty = true;
    }

    const nextCorners: CornerGridBox[] = targets.corners
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({
        c0: r.left / this.cellW - 1.2,
        c1: (r.left + r.width) / this.cellW + 1.2,
        r0: r.top / this.cellH - 0.6,
        r1: (r.top + r.height) / this.cellH + 0.6,
      }));

    if (
      nextCorners.length !== this.corners.length ||
      nextCorners.some(
        (b, i) =>
          Math.abs(b.c0 - this.corners[i].c0) > 0.25 ||
          Math.abs(b.c1 - this.corners[i].c1) > 0.25 ||
          Math.abs(b.r0 - this.corners[i].r0) > 0.25 ||
          Math.abs(b.r1 - this.corners[i].r1) > 0.25,
      )
    ) {
      this.corners = nextCorners;
      this.clDirty = true;
    }
  }

  /** Pointer movement: lightweight O(brush) update; never triggers synchronous canvas repaints. */
  handlePointerMove(x: number, y: number, scene: BackdropScene, now: number): boolean {
    const col = x / this.cellW;
    const row = y / this.cellH;

    if (!this.pointer.active) {
      this.pointer.x = x;
      this.pointer.y = y;
      this.pointer.col = col;
      this.pointer.row = row;
      this.pointer.lastTime = now;
      this.pointer.active = true;
      return false;
    }

    const dxPx = x - this.pointer.x;
    const dyPx = y - this.pointer.y;
    const pxDist = Math.hypot(dxPx, dyPx);
    const dt = Math.max(6, Math.min(80, now - this.pointer.lastTime));
    const instantVel = Math.max(0, Math.min(1, pxDist / dt / 1.35));
    this.pointer.vel = this.pointer.vel * 0.62 + instantVel * 0.38;

    const prevCol = this.pointer.col;
    const prevRow = this.pointer.row;
    const cellDist = Math.hypot(col - prevCol, row - prevRow);
    if (cellDist > 0.22) this.pointer.movedThisTick = true;

    let dirty = false;
    if (scene === 'fields' && cellDist > 0.12) {
      const dirCode = quantizeDir(dxPx, dyPx);
      const steps = Math.max(1, Math.min(20, Math.ceil(cellDist / 1.0)));
      const radC = lerp(5.0, 3.0, this.pointer.vel);
      const radR = lerp(2.6, 1.7, this.pointer.vel);
      for (let s = 1; s <= steps; s++) {
        const u = s / steps;
        this.stampField(
          prevCol + (col - prevCol) * u,
          prevRow + (row - prevRow) * u,
          this.pointer.vel,
          dirCode,
          radC,
          radR,
        );
      }
      dirty = true;
    }

    this.pointer.x = x;
    this.pointer.y = y;
    this.pointer.col = col;
    this.pointer.row = row;
    this.pointer.lastTime = now;
    return dirty;
  }

  handlePointerLeave(): void {
    this.pointer.active = false;
    this.pointer.stillTicks = 0;
  }

  /** Advance one stepped ASCII tick (~95ms). */
  step(scene: BackdropScene, now: number): void {
    this.tick++;

    // Smoothly glide safe-zone cutout on transitions, snapping cleanly once converged so clGrid stays cached
    const dcx = this.targetSafe.cx - this.safe.cx;
    const dcy = this.targetSafe.cy - this.safe.cy;
    const dhw = this.targetSafe.hw - this.safe.hw;
    const dhh = this.targetSafe.hh - this.safe.hh;
    if (Math.abs(dcx) > 0.03 || Math.abs(dcy) > 0.03 || Math.abs(dhw) > 0.03 || Math.abs(dhh) > 0.03) {
      this.safe.cx += dcx * 0.28;
      this.safe.cy += dcy * 0.28;
      this.safe.hw += dhw * 0.28;
      this.safe.hh += dhh * 0.28;
      this.clDirty = true;
    } else if (dcx !== 0 || dcy !== 0 || dhw !== 0 || dhh !== 0) {
      this.safe = { ...this.targetSafe };
      this.clDirty = true;
    }

    if (now - this.pointer.lastTime > 90) {
      this.pointer.vel *= 0.76;
      if (this.pointer.vel < 0.015) this.pointer.vel = 0;
    }
    if (this.pointer.active) {
      if (this.pointer.movedThisTick) this.pointer.stillTicks = 0;
      else this.pointer.stillTicks++;
    }
    this.pointer.movedThisTick = false;

    this.ensureClearanceGrid();

    if (scene === 'fields') this.stepFields();
    else if (scene === 'cards') this.stepCards();
    else if (scene === 'trails') this.stepTrails();
    else if (scene === 'strips') this.stepStrips();
    else if (scene === 'scan') this.stepScan();
    else this.stepTopo();
  }

  /** Pre-warm a scene for static reduced-motion rendering so the composed still frame looks rich. */
  warmForStatic(scene: BackdropScene): void {
    const steps = scene === 'trails' ? 36 : scene === 'fields' ? 12 : scene === 'scan' ? 8 : 4;
    for (let i = 0; i < steps; i++) {
      this.step(scene, 0);
    }
  }

  /** Draw the current scene onto an opaque canvas context (font/textBaseline set once on resize). */
  render(ctx: CanvasRenderingContext2D, scene: BackdropScene, dark: boolean): void {
    this.ensureClearanceGrid();
    const p = dark ? DARK_PALETTE : LIGHT_PALETTE;
    const atlas = this.getAtlas(p, dark);
    // Solid fill for { alpha: false } opaque compositor path (matches --bg exactly)
    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, this.width, this.height);

    this.batcher.reset();
    if (scene === 'fields') this.drawFields(ctx, p, atlas);
    else if (scene === 'cards') this.drawCards(ctx, p, atlas);
    else if (scene === 'trails') this.drawTrails(ctx, p, atlas);
    else if (scene === 'strips') this.drawStrips(ctx, p, atlas);
    else if (scene === 'scan') this.drawScan(ctx, p, atlas);
    else this.drawTopo(ctx, p, atlas);
  }

  // ── Cached isotropic rounded-box SDF clearance ──────────────────────────

  private ensureClearanceGrid(): void {
    const n = this.cols * this.rows;
    if (this.clGrid.length !== n) {
      this.clGrid = new Float32Array(n);
      this.clDirty = true;
    }
    if (!this.clDirty) return;
    this.clDirty = false;

    const { cols, rows, clGrid, corners } = this;
    const { cx, cy, hw, hh } = this.safe;
    const aspect = this.cellW / this.cellH;
    const rad = 2.6;
    const feather = 5.0;
    const bx = Math.max(0.2, hw * aspect - rad);
    const by = Math.max(0.2, hh - rad);
    const cornerCount = corners.length;

    for (let r = 0; r < rows; r++) {
      const py = Math.abs(r - cy);
      const qy = py > by ? py - by : 0;
      const qy2 = qy * qy;
      const rowOff = r * cols;

      for (let c = 0; c < cols; c++) {
        const px = Math.abs(c - cx) * aspect;
        const qx = px > bx ? px - bx : 0;
        const sdf = Math.sqrt(qx * qx + qy2) - rad;
        let f = smoothstep(0.15, feather, sdf);

        if (f > 0.005 && cornerCount > 0) {
          for (let i = 0; i < cornerCount; i++) {
            const box = corners[i];
            const dx = c < box.c0 ? box.c0 - c : c > box.c1 ? c - box.c1 : 0;
            const dy = r < box.r0 ? box.r0 - r : r > box.r1 ? r - box.r1 : 0;
            const dxA = dx * aspect;
            const d2 = dxA * dxA + dy * dy;
            if (d2 < 6.76) {
              // 2.6 * 2.6 = 6.76
              f *= smoothstep(0.1, 2.6, Math.sqrt(d2));
              if (f <= 0.005) {
                f = 0;
                break;
              }
            }
          }
        }
        clGrid[rowOff + c] = f <= 0.005 ? 0 : f;
      }
    }
  }

  /** Fast O(1) clearance lookup for any grid coordinate. */
  private clAt(c: number, r: number): number {
    const ci = c | 0;
    const ri = r | 0;
    if (ci < 0 || ci >= this.cols || ri < 0 || ri >= this.rows) return 0;
    return this.clGrid[ri * this.cols + ci];
  }

  private pushDissolvedChar(code: number, c: number, r: number, colorId: number, baseAlpha: number): void {
    if (c < 1 || c >= this.cols - 1 || r < 1 || r >= this.rows - 1) return;
    const cl = this.clGrid[r * this.cols + c];
    if (cl < 0.06) return;

    let outCode = code;
    let a = baseAlpha * cl * cl;
    let cid = colorId;
    if (cl < 0.34) {
      outCode = CH_DOT;
      a = baseAlpha * cl * 0.45;
      cid = COLOR_INK;
    } else if (cl < 0.62) {
      if (code === CH_DASH || code === CH_EQ) outCode = (c & 1) === 0 ? CH_DOT : CH_DASH;
      else if (code === CH_PIPE || code === CH_PLUS) outCode = CH_COLON;
    }
    this.batcher.push(outCode, c * this.cellW, r * this.cellH, cid, a);
  }

  // =========================================================================
  // 1. FIELDS — Velocity-reactive 2D dwell telemetry + slowed top/bottom rails
  // =========================================================================

  private ensureFields(): FieldsSim {
    if (this.fields && this.fields.cols === this.cols && this.fields.rows === this.rows) {
      return this.fields;
    }
    const n = this.cols * this.rows;
    const sim: FieldsSim = {
      cols: this.cols,
      rows: this.rows,
      energy: new Float32Array(n),
      nextEnergy: new Float32Array(n),
      velField: new Float32Array(n),
      nextVel: new Float32Array(n),
      trail: new Float32Array(n),
      dirField: new Uint8Array(n),
      armed: new Uint8Array(n),
      actC0: this.cols,
      actC1: -1,
      actR0: this.rows,
      actR1: -1,
      captures: [],
      stepSeq: this.fields?.stepSeq ?? 1,
      autoCooldown: 14,
    };

    this.ensureClearanceGrid();
    const s1c = Math.round(this.cols * 0.14);
    const s1r = Math.round(this.rows * 0.28);
    const s2c = Math.round(this.cols * 0.85);
    const s2r = Math.round(this.rows * 0.7);
    if (this.clAt(s1c, s1r) > 0.45) sim.captures.push({ c: s1c, r: s1r, id: sim.stepSeq++, age: 5, maxAge: 46 });
    if (this.clAt(s2c, s2r) > 0.45) sim.captures.push({ c: s2c, r: s2r, id: sim.stepSeq++, age: 5, maxAge: 46 });

    this.fields = sim;
    return sim;
  }

  private stampField(cc: number, cr: number, velNorm: number, dirCode: number, radC: number, radR: number): void {
    const f = this.ensureFields();
    this.ensureClearanceGrid();
    const minC = Math.max(1, Math.floor(cc - radC));
    const maxC = Math.min(f.cols - 2, Math.ceil(cc + radC));
    const minR = Math.max(1, Math.floor(cr - radR));
    const maxR = Math.min(f.rows - 2, Math.ceil(cr + radR));
    const strength = 0.24 + velNorm * 0.66;
    const invRadC = 1 / radC;
    const invRadR = 1 / radR;

    if (minC < f.actC0) f.actC0 = minC;
    if (maxC > f.actC1) f.actC1 = maxC;
    if (minR < f.actR0) f.actR0 = minR;
    if (maxR > f.actR1) f.actR1 = maxR;

    for (let r = minR; r <= maxR; r++) {
      const dy = (r - cr) * invRadR;
      const dy2 = dy * dy;
      const ro = r * f.cols;
      for (let c = minC; c <= maxC; c++) {
        const dx = (c - cc) * invRadC;
        const d2 = dx * dx + dy2;
        if (d2 >= 1) continue;
        const idx = ro + c;
        const fall = 1 - d2;
        f.energy[idx] = Math.min(1.15, f.energy[idx] + fall * strength);
        f.velField[idx] = lerp(f.velField[idx], velNorm, Math.min(0.85, fall * 0.78));
        f.dirField[idx] = dirCode;

        if (velNorm > 0.42 && d2 < 0.5184) {
          // 0.72 * 0.72 = 0.5184
          const trailAdd = (1 - Math.sqrt(d2) / 0.72) * Math.min(1, (velNorm - 0.35) * 1.45);
          if (trailAdd > f.trail[idx]) f.trail[idx] = Math.min(1, trailAdd);
        }
        if (f.energy[idx] > 0.36 && this.clGrid[idx] > 0.45) {
          f.armed[idx] = 6;
        }
      }
    }
  }

  private stepFields(): void {
    const f = this.ensureFields();
    f.autoCooldown--;
    if (f.autoCooldown <= 0) {
      f.autoCooldown = 16 + Math.floor(Math.random() * 14);
      for (let tries = 0; tries < 12; tries++) {
        const rc = 5 + Math.floor(Math.random() * Math.max(1, f.cols - 12));
        const rr = 3 + Math.floor(Math.random() * Math.max(1, f.rows - 6));
        if (this.clAt(rc, rr) > 0.58) {
          if (Math.random() < 0.35) {
            const dir = Math.random() < 0.5 ? 0 : 1;
            for (let k = 0; k < 5; k++) {
              this.stampField(rc + k * 2, rr + (dir === 1 ? -k * 0.5 : 0), 0.72, dir, 3.4, 1.8);
            }
          } else {
            this.stampField(rc, rr, 0.22, 0, 5.4, 2.7);
          }
          break;
        }
      }
    }

    // Active bounding-box diffusion: skip completely calm regions on large viewports
    if (f.actC0 <= f.actC1 && f.actR0 <= f.actR1) {
      const { cols, rows, energy: eS, nextEnergy: eD, velField: vS, nextVel: vD, trail, armed } = f;
      const rStart = Math.max(1, f.actR0 - 1);
      const rEnd = Math.min(rows - 2, f.actR1 + 1);
      const cStart = Math.max(1, f.actC0 - 1);
      const cEnd = Math.min(cols - 2, f.actC1 + 1);

      let nextC0 = cols;
      let nextC1 = -1;
      let nextR0 = rows;
      let nextR1 = -1;

      for (let r = rStart; r <= rEnd; r++) {
        const ro = r * cols;
        for (let c = cStart; c <= cEnd; c++) {
          const idx = ro + c;
          const nE = (eS[idx - 1] + eS[idx + 1] + eS[idx - cols] + eS[idx + cols]) * 0.25;
          const nV = (vS[idx - 1] + vS[idx + 1] + vS[idx - cols] + vS[idx + cols]) * 0.25;
          const ne = (eS[idx] * 0.68 + nE * 0.32) * 0.86;
          const outE = ne < 0.01 ? 0 : ne;
          eD[idx] = outE;
          vD[idx] = outE > 0 || trail[idx] > 0 ? (vS[idx] * 0.74 + nV * 0.26) * 0.96 : 0;

          let tr = trail[idx];
          if (tr > 0) {
            tr *= 0.895;
            if (tr < 0.03) tr = 0;
            trail[idx] = tr;
          }

          let arm = armed[idx];
          if (arm > 0 && outE < 0.16 && tr < 0.2) {
            arm--;
            if (arm === 1 && c < cols - 5 && this.clGrid[idx] > 0.45) {
              let nearExisting = false;
              for (let ci = 0; ci < f.captures.length; ci++) {
                const cap = f.captures[ci];
                const dcx = (cap.c - c) * 0.6;
                const dcr = cap.r - r;
                if (dcx * dcx + dcr * dcr < 36) {
                  nearExisting = true;
                  break;
                }
              }
              if (!nearExisting) {
                f.captures.push({ c, r, id: f.stepSeq++, age: 0, maxAge: 48 });
                if (f.stepSeq > 24) f.stepSeq = 1;
                if (f.captures.length > 8) f.captures.shift();
              }
              arm = 0;
            }
            armed[idx] = arm;
          }

          if (outE > 0 || tr > 0 || arm > 0) {
            if (c < nextC0) nextC0 = c;
            if (c > nextC1) nextC1 = c;
            if (r < nextR0) nextR0 = r;
            if (r > nextR1) nextR1 = r;
          }
        }
      }

      // Clear old stale cells along the swapped buffer border so double-buffering stays exact
      for (let r = rStart; r <= rEnd; r++) {
        const ro = r * cols;
        for (let c = cStart; c <= cEnd; c++) {
          const idx = ro + c;
          eS[idx] = eD[idx];
          vS[idx] = vD[idx];
        }
      }

      f.actC0 = nextC0;
      f.actC1 = nextC1;
      f.actR0 = nextR0;
      f.actR1 = nextR1;
    }

    for (let i = f.captures.length - 1; i >= 0; i--) {
      f.captures[i].age++;
      if (f.captures[i].age > f.captures[i].maxAge) f.captures.splice(i, 1);
    }
  }

  private drawFields(ctx: CanvasRenderingContext2D, p: Palette, atlas: GlyphAtlas | null): void {
    const f = this.ensureFields();
    const { cols, rows, energy, velField, trail, dirField } = f;
    const { clGrid, batcher, cellW, cellH, sinC1, cosC1, sinC2, cosC2, sinR1, cosR1, sinR2, cosR2 } = this;
    const t = this.tick * 0.11;
    // Slowed top & bottom working-copy frame tick rails (~2.5 ticks/sec)
    const railPhaseShift = this.tick >> 2;
    const boost = p.boost;

    // Separable trig: precompute 1D waves (~300 trig calls instead of ~20,000 per frame)
    const t1 = t * 1.15;
    const t2 = t * 0.7;
    for (let c = 1; c < cols - 1; c++) {
      const a1 = c * 0.11 - t1;
      const a2 = c * 0.06 + t2;
      sinC1[c] = Math.sin(a1);
      cosC1[c] = Math.cos(a1);
      sinC2[c] = Math.sin(a2);
      cosC2[c] = Math.cos(a2);
    }
    for (let r = 1; r < rows - 1; r++) {
      const b1 = r * 0.28;
      const b2 = r * 0.42;
      sinR1[r] = Math.sin(b1);
      cosR1[r] = Math.cos(b1);
      sinR2[r] = Math.sin(b2);
      cosR2[r] = Math.cos(b2);
    }

    for (let r = 1; r < rows - 1; r++) {
      const y = r * cellH;
      const ro = r * cols;
      const isRail = r === 1 || r === rows - 2;

      if (isRail) {
        for (let c = 1; c < cols - 1; c++) {
          const cl = clGrid[ro + c];
          if (cl <= 0.03) continue;
          const phase = (c + railPhaseShift) & 3;
          if (phase === 0) batcher.push(CH_PIPE, c * cellW, y, COLOR_INK, 0.18 * cl * boost);
          else if (phase === 2) batcher.push(CH_DOT, c * cellW, y, COLOR_INK, 0.09 * cl * boost);
        }
        continue;
      }

      const isBand = r % 3 === 0;
      const sr1 = sinR1[r];
      const cr1 = cosR1[r];
      const sr2 = sinR2[r];
      const cr2 = cosR2[r];

      for (let c = 1; c < cols - 1; c++) {
        const idx = ro + c;
        const cl = clGrid[idx];
        if (cl <= 0.03) continue;

        const e = energy[idx];
        const tr = trail[idx];

        let code = 0;
        let cid = COLOR_INK;
        let alpha = 0;

        if (tr > 0.12 || e > 0.14) {
          const v = velField[idx];
          const dir = dirField[idx];
          cid = velocityColorId(v);
          if (tr > 0.34 && v > 0.52) {
            code = tr > 0.78 && e > 0.7 ? CH_STAR : tr > 0.52 ? DIR_FAST_CODES[dir] : DIR_MED_CODES[dir];
            alpha = (0.34 + (tr * 0.58 > 0.56 ? 0.56 : tr * 0.58)) * cl;
          } else if (v >= 0.34 && e > 0.26) {
            const mi = Math.floor(e * 4.5);
            code = FIELDS_MED_CODES[mi > 4 ? 4 : mi];
            alpha = (0.26 + (e * 0.48 > 0.5 ? 0.5 : e * 0.48)) * cl;
          } else if (tr > 0.12) {
            code = tr > 0.22 ? DIR_MED_CODES[dir] : CH_DOT;
            alpha = (0.18 + tr * 0.45) * cl;
          } else {
            const si = Math.floor(e * 4.2);
            code = FIELDS_SLOW_CODES[si > 4 ? 4 : si];
            alpha = (0.2 + (e * 0.52 > 0.46 ? 0.46 : e * 0.52)) * cl;
          }
        } else {
          // sin(a1 + b1) = sin(a1)cos(b1) + cos(a1)sin(b1); cos(a2 - b2) = cos(a2)cos(b2) + sin(a2)sin(b2)
          const w1 = sinC1[c] * cr1 + cosC1[c] * sr1;
          const w2 = cosC2[c] * cr2 + sinC2[c] * sr2;
          const ambient = (w1 * 0.55 + w2 * 0.45) * 0.5 + 0.5;

          if (isBand && ambient > 0.48) {
            code = ambient > 0.78 ? CH_EQ : ambient > 0.62 ? CH_DASH : CH_COLON;
            cid = ambient > 0.72 ? COLOR_GREEN : ambient > 0.56 ? COLOR_BLUE : COLOR_ORANGE;
            alpha = (0.12 + (ambient - 0.48) * 0.25) * cl * boost;
          } else if (((c + r) & 1) === 0) {
            code = ambient > 0.72 ? CH_COLON : ambient > 0.34 ? CH_DOT : CH_APOS;
            cid = ambient > 0.74 ? COLOR_GREEN : ambient < 0.28 ? COLOR_BLUE : COLOR_INK;
            alpha = (0.08 + ambient * 0.1) * cl * boost;
          } else if (ambient > 0.8) {
            code = CH_DOT;
            cid = COLOR_ORANGE;
            alpha = 0.1 * cl * boost;
          }
        }

        if (code !== 0) {
          if (cl < 0.34 && code !== CH_DOT) {
            code = CH_DOT;
            alpha *= 0.7;
          }
          batcher.push(code, c * cellW, y, cid, alpha);
        }
      }
    }

    // Add subtle expanding green settle dots to the batch before flushing
    for (let i = 0; i < f.captures.length; i++) {
      const cap = f.captures[i];
      if (cap.age >= 10) continue;
      const cl = this.clAt(cap.c, cap.r);
      if (cl < 0.25) continue;
      const rad = 1.4 + cap.age * 0.45;
      const a = (1 - cap.age / 10) * 0.35 * cl;
      const cL = Math.round(cap.c + 1 - rad * 1.4);
      const cR = Math.round(cap.c + 1 + rad * 1.4);
      const rT = Math.round(cap.r - rad * 0.65);
      const rB = Math.round(cap.r + rad * 0.65);
      if (cL > 1 && this.clAt(cL, cap.r) > 0.35) batcher.push(CH_DOT, cL * cellW, cap.r * cellH, COLOR_GREEN, a);
      if (cR < cols - 2 && this.clAt(cR, cap.r) > 0.35) batcher.push(CH_DOT, cR * cellW, cap.r * cellH, COLOR_GREEN, a);
      if (rT > 1 && this.clAt(cap.c + 1, rT) > 0.35) batcher.push(CH_DOT, (cap.c + 1) * cellW, rT * cellH, COLOR_GREEN, a);
      if (rB < rows - 2 && this.clAt(cap.c + 1, rB) > 0.35) batcher.push(CH_DOT, (cap.c + 1) * cellW, rB * cellH, COLOR_GREEN, a);
    }

    batcher.flush(ctx, p, atlas);

    // Draw crisp settled-step badges cleanly on top (at most 8 badges)
    for (let i = 0; i < f.captures.length; i++) {
      const cap = f.captures[i];
      const cl = this.clAt(cap.c, cap.r);
      if (cl < 0.25) continue;
      const life = Math.min(1, cap.age / 4) * Math.min(1, (cap.maxAge - cap.age) / 12) * cl;
      const bx = cap.c * cellW;
      const by = cap.r * cellH;
      const ai1 = Math.max(1, Math.min(ALPHA_LEVELS - 1, Math.round(0.88 * life * (ALPHA_LEVELS - 1))));
      ctx.fillStyle = p.bg;
      ctx.fillRect(bx - 1, by, cellW * 3 + 2, cellH);
      ctx.fillStyle = p.styles[COLOR_GREEN * ALPHA_LEVELS + ai1];
      ctx.fillText('[+]', bx, by);

      if (cap.r + 1 < rows - 2 && this.clAt(cap.c, cap.r + 1) > 0.35) {
        const ai2 = Math.max(1, Math.min(ALPHA_LEVELS - 1, Math.round(0.52 * life * (ALPHA_LEVELS - 1))));
        const label = cap.id < 10 ? `s0${cap.id}` : `s${cap.id}`;
        ctx.fillStyle = p.bg;
        ctx.fillRect(bx - 1, by + cellH, cellW * 3 + 2, cellH);
        ctx.fillStyle = p.styles[COLOR_GREEN * ALPHA_LEVELS + ai2];
        ctx.fillText(label, bx, by + cellH);
      }
    }
  }

  // =========================================================================
  // 2. CARDS — Soft-focus settling wireframes with progressive ASCII dissolve
  // =========================================================================

  private buildCards(): void {
    const key = `${this.cols}x${this.rows}`;
    if (this.cards.builtKey === key) return;
    this.cards.builtKey = key;

    const list: CardItem[] = [];
    const stepC = 11;
    const stepR = 6;
    for (let rowIdx = 0, r = 1; r < this.rows - 4; rowIdx++, r += stepR) {
      const stagger = (rowIdx & 1) * 5;
      for (let c = 1 + stagger; c < this.cols - 7; c += stepC) {
        list.push({
          c,
          r,
          mode: list.length % 5 === 0 ? 'settled' : 'idle',
          timer: 10 + Math.floor(Math.random() * 44),
          screenIdx: (list.length * 2 + rowIdx) % CARD_SCREENS.length,
          stepNum: (list.length % 9) + 1,
        });
      }
    }
    this.cards.cards = list;
  }

  private stepCards(): void {
    this.buildCards();
    const pActive = this.pointer.active;
    const pCol = this.pointer.col;
    const pRow = this.pointer.row;
    const list = this.cards.cards;

    for (let i = 0; i < list.length; i++) {
      const card = list[i];
      if (pActive && pCol >= card.c - 1 && pCol <= card.c + 7 && pRow >= card.r - 1 && pRow <= card.r + 5) {
        if (card.mode === 'idle' && this.clAt(card.c + 3, card.r + 2) > 0.35) {
          card.mode = 'motion';
          card.timer = 8;
        }
      }
      card.timer--;
      if (card.timer <= 0) {
        if (card.mode === 'idle') {
          if (Math.random() < 0.32) {
            card.mode = 'motion';
            card.timer = 7 + Math.floor(Math.random() * 6);
          } else {
            card.timer = 18 + Math.floor(Math.random() * 34);
          }
        } else if (card.mode === 'motion') {
          card.mode = 'settled';
          card.screenIdx = (card.screenIdx + 1) % CARD_SCREENS.length;
          card.stepNum = (card.stepNum % 9) + 1;
          card.timer = 20;
        } else {
          card.mode = 'idle';
          card.timer = 24 + Math.floor(Math.random() * 42);
        }
      }
    }
  }

  private drawCards(ctx: CanvasRenderingContext2D, p: Palette, atlas: GlyphAtlas | null): void {
    this.buildCards();
    const { cols, rows, clGrid, batcher, cellW, cellH } = this;
    const boost = p.boost;

    for (let r = 1; r < rows - 1; r += 2) {
      const y = r * cellH;
      const ro = r * cols;
      for (let c = 2; c < cols - 1; c += 4) {
        const cl = clGrid[ro + c];
        if (cl < 0.1) continue;
        batcher.push(CH_DOT, c * cellW, y, COLOR_INK, 0.08 * cl * cl * boost);
      }
    }

    const list = this.cards.cards;
    for (let i = 0; i < list.length; i++) {
      const card = list[i];
      if (
        this.clAt(card.c, card.r) < 0.08 &&
        this.clAt(card.c + 6, card.r) < 0.08 &&
        this.clAt(card.c, card.r + 4) < 0.08 &&
        this.clAt(card.c + 6, card.r + 4) < 0.08
      ) {
        continue;
      }

      const isSettled = card.mode === 'settled';
      const isMotion = card.mode === 'motion';
      const fade = isSettled ? Math.min(1, card.timer / 7) : 1;

      const borderCid = isSettled ? COLOR_GREEN : isMotion ? COLOR_ORANGE : COLOR_INK;
      const borderAlpha = isSettled ? 0.34 + fade * 0.48 : isMotion ? 0.38 : 0.17 * boost;

      for (let dx = 0; dx < 7; dx++) {
        const code = CARD_TOP.charCodeAt(dx);
        this.pushDissolvedChar(code, card.c + dx, card.r, borderCid, borderAlpha);
        this.pushDissolvedChar(code, card.c + dx, card.r + 4, borderCid, borderAlpha);
      }
      for (let dy = 1; dy <= 3; dy++) {
        this.pushDissolvedChar(CH_PIPE, card.c, card.r + dy, borderCid, borderAlpha);
        this.pushDissolvedChar(CH_PIPE, card.c + 6, card.r + dy, borderCid, borderAlpha);
      }

      const lines = CARD_SCREENS[card.screenIdx];
      for (let dy = 0; dy < 3; dy++) {
        const rowStr = isMotion ? CARD_BLUR_LINES[(this.tick + dy + card.c) & 3] : lines[dy];
        const innerCid = isMotion ? (dy === 1 ? COLOR_BLUE : COLOR_INK) : isSettled && dy === 0 ? COLOR_GREEN : COLOR_INK;
        const innerAlpha = isMotion ? 0.24 * boost : (isSettled ? 0.34 : 0.14) * boost;
        for (let dx = 0; dx < rowStr.length; dx++) {
          const code = rowStr.charCodeAt(dx);
          if (code !== 32) {
            this.pushDissolvedChar(code, card.c + 1 + dx, card.r + 1 + dy, innerCid, innerAlpha);
          }
        }
      }

      if (isSettled) {
        this.pushDissolvedChar(48, card.c + 7, card.r + 1, COLOR_GREEN, 0.72 * fade); // '0'
        this.pushDissolvedChar(48 + card.stepNum, card.c + 8, card.r + 1, COLOR_GREEN, 0.72 * fade);
      }
    }

    batcher.flush(ctx, p, atlas);
  }

  // =========================================================================
  // 3. TRAILS — Paired green/ink boot strides & numbered step milestones
  // =========================================================================

  private ensureTrails(): void {
    const desiredWalkers = this.cols >= 120 ? 3 : 2;
    const key = `${desiredWalkers}`;
    if (this.trails.initKey === key && this.trails.walkers.length > 0) return;

    this.trails.initKey = key;
    this.trails.walkers = [
      { c: 8, r: 5, angle: 0.22, foot: 0, stride: 0, pause: 0, kind: 'main', lastMilestone: null, returnTarget: null },
      {
        c: Math.max(12, this.cols - 10),
        r: Math.max(6, this.rows - 6),
        angle: -2.9,
        foot: 1,
        stride: 3,
        pause: 0,
        kind: 'branch',
        lastMilestone: null,
        returnTarget: null,
      },
    ];
    if (desiredWalkers >= 3) {
      this.trails.walkers.push({
        c: Math.max(10, Math.round(this.cols * 0.18)),
        r: Math.max(6, this.rows - 6),
        angle: -0.45,
        foot: 0,
        stride: 5,
        pause: 0,
        kind: 'main',
        lastMilestone: null,
        returnTarget: null,
      });
    }
    this.trails.prints = [];
    this.trails.milestones = [];
    this.trails.links = [];
    this.trails.stepSeq = 1;

    this.ensureClearanceGrid();
    const savedTick = this.tick;
    for (let i = 0; i < 34; i++) {
      this.tick = i;
      this.stepTrailsInternal();
    }
    this.tick = savedTick;
  }

  private addTrailMilestone(
    c: number,
    r: number,
    kind: 'main' | 'branch' | 'return' | 'cursor',
    from: TrailMilestone | null,
  ): TrailMilestone | null {
    if (this.clAt(Math.round(c), Math.round(r)) < 0.38) return null;
    for (let i = 0; i < this.trails.milestones.length; i++) {
      const m = this.trails.milestones[i];
      const dx = (m.c - c) * 0.65;
      const dy = m.r - r;
      if (dx * dx + dy * dy < 23.04) return m; // 4.8^2
    }
    const m: TrailMilestone = {
      c: Math.max(3, Math.min(this.cols - 6, Math.round(c))),
      r: Math.max(2, Math.min(this.rows - 3, Math.round(r))),
      id: this.trails.stepSeq++,
      kind,
      age: 0,
      maxAge: 82,
    };
    if (this.trails.stepSeq > 19) this.trails.stepSeq = 1;
    this.trails.milestones.push(m);
    if (this.trails.milestones.length > 10) this.trails.milestones.shift();

    if (from && this.trails.milestones.includes(from)) {
      this.trails.links.push({
        c0: from.c + 1,
        r0: from.r,
        c1: m.c + 1,
        r1: m.r,
        kind,
        age: 0,
        maxAge: 64,
      });
      if (this.trails.links.length > 10) this.trails.links.shift();
    }
    return m;
  }

  private stepTrails(): void {
    this.ensureTrails();
    this.stepTrailsInternal();
  }

  private stepTrailsInternal(): void {
    const tr = this.trails;
    for (let i = tr.prints.length - 1; i >= 0; i--) {
      tr.prints[i].age++;
      if (tr.prints[i].age > tr.prints[i].maxAge) tr.prints.splice(i, 1);
    }
    for (let i = tr.milestones.length - 1; i >= 0; i--) {
      tr.milestones[i].age++;
      if (tr.milestones[i].age > tr.milestones[i].maxAge) tr.milestones.splice(i, 1);
    }
    for (let i = tr.links.length - 1; i >= 0; i--) {
      tr.links[i].age++;
      if (tr.links[i].age > tr.links[i].maxAge) tr.links.splice(i, 1);
    }

    if (this.pointer.active && this.pointer.stillTicks === 7) {
      this.addTrailMilestone(this.pointer.col - 1, this.pointer.row, 'cursor', null);
    }

    if ((this.tick & 1) !== 0) return;

    for (let wi = 0; wi < tr.walkers.length; wi++) {
      const w = tr.walkers[wi];
      if (w.pause > 0) {
        w.pause--;
        continue;
      }

      w.angle += (Math.random() - 0.5) * 0.36;

      if (w.returnTarget && tr.milestones.includes(w.returnTarget)) {
        const targetAngle = Math.atan2((w.returnTarget.r - w.r) * 1.6, w.returnTarget.c - w.c);
        let diff = targetAngle - w.angle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        w.angle += diff * 0.24;
        if (Math.hypot(w.returnTarget.c - w.c, (w.returnTarget.r - w.r) * 1.6) < 4) {
          w.returnTarget.age = Math.min(w.returnTarget.age, 12);
          w.returnTarget = null;
          w.kind = 'main';
          w.pause = 4;
        }
      } else if (this.pointer.active && this.clAt(this.pointer.col, this.pointer.row) > 0.5) {
        const targetAngle = Math.atan2((this.pointer.row - w.r) * 1.6, this.pointer.col - w.c);
        let diff = targetAngle - w.angle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        w.angle += diff * 0.14;
      }

      const lookC = w.c + Math.cos(w.angle) * 2.8;
      const lookR = w.r + Math.sin(w.angle) * 1.5;
      const nearEdge = lookC < 3.5 || lookC > this.cols - 4.5 || lookR < 2.8 || lookR > this.rows - 2.8;
      const nearUi = this.clAt(Math.round(lookC), Math.round(lookR)) < 0.4;

      if (nearEdge) {
        const toCenter = Math.atan2((this.rows * 0.5 - w.r) * 1.5, this.cols * 0.5 - w.c);
        let diff = toCenter - w.angle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        w.angle += diff * 0.55;
      } else if (nearUi) {
        const away = Math.atan2((w.r - this.safe.cy) * 1.6, w.c - this.safe.cx);
        w.angle = away + (w.kind === 'branch' ? -1.15 : 1.15);
      }

      w.c = Math.max(2.5, Math.min(this.cols - 3.5, w.c + Math.cos(w.angle) * 1.85));
      w.r = Math.max(2, Math.min(this.rows - 2.5, w.r + Math.sin(w.angle) * 1.0));

      const perp = w.angle + (w.foot === 0 ? Math.PI / 2 : -Math.PI / 2);
      const fc = Math.round(w.c + Math.cos(perp) * 0.85);
      const fr = Math.round(w.r + Math.sin(perp) * 0.52);

      if (this.clAt(fc, fr) > 0.22) {
        tr.prints.push({
          c: fc,
          r: fr,
          greenFoot: w.foot === 0,
          kind: w.kind,
          age: 0,
          maxAge: 44,
        });
      }

      w.foot = w.foot === 0 ? 1 : 0;
      w.stride++;

      if (w.stride % 7 === 0 && this.clAt(Math.round(w.c), Math.round(w.r)) > 0.42) {
        const m = this.addTrailMilestone(w.c - 1, w.r, w.kind, w.lastMilestone);
        if (m) {
          w.lastMilestone = m;
          w.pause = 5;
          const roll = Math.random();
          if (roll < 0.25 && tr.milestones.length >= 3) {
            w.kind = 'return';
            w.returnTarget = tr.milestones[0];
          } else if (roll < 0.52) {
            w.kind = 'branch';
            w.returnTarget = null;
          } else {
            w.kind = 'main';
            w.returnTarget = null;
          }
        }
      }
    }
  }

  private drawTrails(ctx: CanvasRenderingContext2D, p: Palette, atlas: GlyphAtlas | null): void {
    this.ensureTrails();
    const tr = this.trails;
    const { cols, rows, clGrid, batcher, cellW, cellH, sinC1, cosC1, sinR1, cosR1 } = this;
    const boost = p.boost;
    const t = this.tick * 0.06;

    // Separable trig for breathing paper grain
    for (let c = 2; c < cols - 1; c += 4) {
      const a = c * 0.08 - t;
      sinC1[c] = Math.sin(a);
      cosC1[c] = Math.cos(a);
    }
    for (let r = 2; r < rows - 1; r += 2) {
      const b = r * 0.22;
      sinR1[r] = Math.sin(b);
      cosR1[r] = Math.cos(b);
    }

    for (let r = 2; r < rows - 1; r += 2) {
      const y = r * cellH;
      const ro = r * cols;
      const sr = sinR1[r];
      const cr = cosR1[r];
      for (let c = 2; c < cols - 1; c += 4) {
        const cl = clGrid[ro + c];
        if (cl < 0.14) continue;
        const wave = (sinC1[c] * cr + cosC1[c] * sr) * 0.5 + 0.5;
        batcher.push(CH_DOT, c * cellW, y, COLOR_INK, (0.05 + wave * 0.055) * cl * cl * boost);
      }
    }

    for (let i = 0; i < tr.links.length; i++) {
      const ln = tr.links[i];
      const life = Math.min(1, (ln.maxAge - ln.age) / 16);
      const steps = Math.max(3, Math.ceil(Math.hypot(ln.c1 - ln.c0, ln.r1 - ln.r0)));
      const cid = ln.kind === 'branch' ? COLOR_ORANGE : ln.kind === 'return' ? COLOR_BLUE : COLOR_INK;
      const baseA = (ln.kind === 'main' ? 0.16 : 0.28) * life * boost;
      for (let s = 2; s < steps - 1; s += 2) {
        const u = s / steps;
        const c = Math.round(ln.c0 + (ln.c1 - ln.c0) * u);
        const r = Math.round(ln.r0 + (ln.r1 - ln.r0) * u);
        const cl = this.clAt(c, r);
        if (cl < 0.3) continue;
        batcher.push(CH_DOT, c * cellW, r * cellH, cid, baseA * cl);
      }
    }

    for (let i = 0; i < tr.prints.length; i++) {
      const pr = tr.prints[i];
      const cl = this.clAt(pr.c, pr.r);
      if (cl < 0.14) continue;
      const life = 1 - pr.age / pr.maxAge;
      const code = life > 0.68 ? CH_O : life > 0.36 ? CH_COLON : CH_DOT;
      const cid =
        pr.kind === 'return'
          ? COLOR_BLUE
          : pr.kind === 'branch' && !pr.greenFoot
            ? COLOR_ORANGE
            : pr.greenFoot
              ? COLOR_GREEN
              : COLOR_INK;
      const alpha = (pr.greenFoot || pr.kind !== 'main' ? 0.64 : 0.35 * boost) * life * cl;
      batcher.push(code, pr.c * cellW, pr.r * cellH, cid, alpha);
    }

    // Add milestone settle halo dots into batch
    for (let i = 0; i < tr.milestones.length; i++) {
      const m = tr.milestones[i];
      if (m.age >= 12) continue;
      const cl = this.clAt(m.c + 1, m.r);
      if (cl < 0.25) continue;
      const k = m.age / 12;
      const cid = m.kind === 'branch' ? COLOR_ORANGE : m.kind === 'return' ? COLOR_BLUE : COLOR_GREEN;
      const a = (1 - k) * 0.42 * cl;
      const spread = Math.round(1 + k * 2.5);
      if (m.c - spread > 1) batcher.push(CH_DOT, (m.c - spread) * cellW, m.r * cellH, cid, a);
      if (m.c + 3 + spread < cols - 1) batcher.push(CH_DOT, (m.c + 3 + spread) * cellW, m.r * cellH, cid, a);
      if (m.r - 1 > 1) batcher.push(CH_DOT, (m.c + 1) * cellW, (m.r - 1) * cellH, cid, a);
      if (m.r + 1 < rows - 1) batcher.push(CH_DOT, (m.c + 1) * cellW, (m.r + 1) * cellH, cid, a);
    }

    batcher.flush(ctx, p, atlas);

    for (let i = 0; i < tr.milestones.length; i++) {
      const m = tr.milestones[i];
      const cl = this.clAt(m.c + 1, m.r);
      if (cl < 0.25) continue;
      const life = Math.min(1, m.age / 5) * Math.min(1, (m.maxAge - m.age) / 18) * cl;
      const cid = m.kind === 'branch' ? COLOR_ORANGE : m.kind === 'return' ? COLOR_BLUE : COLOR_GREEN;
      const ai = Math.max(1, Math.min(ALPHA_LEVELS - 1, Math.round(0.78 * life * (ALPHA_LEVELS - 1))));
      const tag = m.kind === 'cursor' ? '[+]' : m.id < 10 ? `[0${m.id}]` : `[${m.id}]`;
      const mx = m.c * cellW;
      const my = m.r * cellH;
      ctx.fillStyle = p.bg;
      ctx.fillRect(mx - 1, my, cellW * tag.length + 2, cellH);
      ctx.fillStyle = p.styles[cid * ALPHA_LEVELS + ai];
      ctx.fillText(tag, mx, my);
    }
  }

  // =========================================================================
  // 4. STRIPS — Parallax filmstrip reels & hover playhead scrubbing
  // =========================================================================

  private buildStrips(): void {
    const key = `${this.rows}`;
    if (this.strips.builtKey === key) return;
    this.strips.builtKey = key;

    const lanes: StripLane[] = [];
    let idx = 0;
    for (let r = 3; r < this.rows - 3; r += 6) {
      const baseSpeed = (idx & 1) === 0 ? 0.14 + (idx % 3) * 0.045 : -(0.14 + (idx % 3) * 0.045);
      lanes.push({ row: r, offset: idx * 17.3, baseSpeed, speed: baseSpeed });
      idx++;
    }
    this.strips.lanes = lanes;
  }

  private stepStrips(): void {
    this.buildStrips();
    const pActive = this.pointer.active;
    const pCol = this.pointer.col;
    const pRow = this.pointer.row;

    for (let i = 0; i < this.strips.lanes.length; i++) {
      const lane = this.strips.lanes[i];
      const hovered = pActive && Math.abs(pRow - (lane.row + 1)) <= 2.2 && this.clAt(pCol, lane.row + 1) > 0.3;
      const targetSpeed = hovered ? lane.baseSpeed * 0.12 : lane.baseSpeed;
      lane.speed = lerp(lane.speed, targetSpeed, 0.22);
      lane.offset += lane.speed;
    }
  }

  private drawStrips(ctx: CanvasRenderingContext2D, p: Palette, atlas: GlyphAtlas | null): void {
    this.buildStrips();
    const { cols, rows, clGrid, batcher, cellW, cellH } = this;
    const boost = p.boost;

    for (let r = 1; r < rows - 1; r += 2) {
      const y = r * cellH;
      const ro = r * cols;
      for (let c = 2; c < cols - 1; c += 5) {
        const cl = clGrid[ro + c];
        if (cl < 0.12) continue;
        batcher.push(CH_DOT, c * cellW, y, COLOR_INK, 0.06 * cl * cl * boost);
      }
    }

    const FRAME_W = 7;
    const pActive = this.pointer.active;
    const pCol = this.pointer.col;
    const pRow = this.pointer.row;

    for (let li = 0; li < this.strips.lanes.length; li++) {
      const lane = this.strips.lanes[li];
      const rTop = lane.row;
      const rMid = lane.row + 1;
      const rBot = lane.row + 2;
      const laneHovered = pActive && Math.abs(pRow - rMid) <= 2.2 && this.clAt(pCol, rMid) > 0.3;

      const shift = Math.floor(lane.offset);
      const firstIdx = Math.floor(-shift / FRAME_W) - 1;
      const count = Math.ceil(cols / FRAME_W) + 3;

      for (let k = 0; k < count; k++) {
        const fIdx = firstIdx + k;
        const c0 = fIdx * FRAME_W + shift;
        if (c0 + FRAME_W < 0 || c0 >= cols) continue;

        const hash = Math.abs((fIdx * 37 + li * 91) % 23);
        const kind = hash === 2 || hash === 11 || hash === 19 ? 1 : hash === 5 || hash === 16 ? 2 : hash === 9 ? 3 : 0;
        const isLoupe = laneHovered && Math.abs(c0 + 3 - pCol) < 3.6;

        const borderCid =
          isLoupe || kind === 1 ? COLOR_GREEN : kind === 2 ? COLOR_ORANGE : kind === 3 ? COLOR_BLUE : COLOR_INK;
        const borderAlpha = isLoupe
          ? 0.85
          : kind === 1
            ? 0.56
            : kind === 2 || kind === 3
              ? 0.38
              : 0.16 * boost;

        const topStr = isLoupe ? '+-----+' : kind === 1 ? '+--.--+' : '. - . -';
        const botStr = isLoupe ? '+--^--+' : kind === 1 ? '+--^--+' : '. - . -';
        const railAlpha = isLoupe || kind === 1 ? borderAlpha * 0.85 : 0.14 * boost;

        for (let dx = 0; dx < FRAME_W; dx++) {
          const cc = c0 + dx;
          const tc = topStr.charCodeAt(dx);
          const bc = botStr.charCodeAt(dx);
          if (tc !== 32) this.pushDissolvedChar(tc, cc, rTop, borderCid, railAlpha);
          if (bc !== 32) this.pushDissolvedChar(bc, cc, rBot, borderCid, railAlpha);
        }

        this.pushDissolvedChar(isLoupe ? 91 : CH_PIPE, c0, rMid, borderCid, borderAlpha); // '[' or '|'
        this.pushDissolvedChar(isLoupe ? 93 : CH_PIPE, c0 + FRAME_W - 1, rMid, borderCid, borderAlpha); // ']' or '|'

        const innerAlpha = isLoupe ? 0.82 : kind === 1 ? 0.44 : 0.15 * boost;
        const innerCid = isLoupe ? COLOR_GREEN : kind === 2 ? COLOR_ORANGE : kind === 3 ? COLOR_BLUE : COLOR_INK;
        if (isLoupe) {
          const stepNum = (Math.abs(fIdx) % 19) + 1;
          this.pushDissolvedChar(115, c0 + 1, rMid, innerCid, innerAlpha); // 's'
          this.pushDissolvedChar(48 + Math.floor(stepNum / 10), c0 + 2, rMid, innerCid, innerAlpha);
          this.pushDissolvedChar(48 + (stepNum % 10), c0 + 3, rMid, innerCid, innerAlpha);
        } else {
          const content = FRAME_GLYPHS[Math.abs(fIdx * 5 + li * 3) % FRAME_GLYPHS.length];
          for (let dx = 0; dx < 4; dx++) {
            const code = content.charCodeAt(dx);
            if (code !== 32) this.pushDissolvedChar(code, c0 + 1 + dx, rMid, innerCid, innerAlpha);
          }
        }
      }
    }

    batcher.flush(ctx, p, atlas);
  }

  // =========================================================================
  // 5. SCAN — Editorial OCR text field & localized optical reading bands
  // =========================================================================

  private buildScan(): void {
    const key = `${this.cols}x${this.rows}`;
    if (this.scan.builtKey === key) return;
    this.scan.builtKey = key;

    const slots: ScanSlot[] = [];
    let rowBand = 0;
    for (let r = 2; r < this.rows - 2; ) {
      const rowHash = hash2d(r, 19);
      let c = 2 + (rowHash % 10);
      let lastWordIdx = -1;

      while (c < this.cols - 9) {
        const h = hash2d(c, r);
        // Leave organic breathing voids (~22% of candidate slots) so rows never look like uniform wallpaper
        if (h % 9 < 2) {
          c += 6 + ((h >>> 4) % 7);
          continue;
        }
        let wIdx = (h >>> 8) % SCAN_VOCAB.length;
        if (wIdx === lastWordIdx) wIdx = (wIdx + 7) % SCAN_VOCAB.length;
        lastWordIdx = wIdx;
        const entry = SCAN_VOCAB[wIdx];
        if (c + entry.w.length + 2 >= this.cols) break;

        const seedActive = (h >>> 16) % 13 === 0;
        const holdMax = 18 + ((h >>> 20) % 18);
        slots.push({
          c,
          r,
          word: entry.w,
          kind: entry.k,
          style: (h >>> 12) & 3,
          restAlpha: 0.095 + (((h >>> 24) & 7) / 7) * 0.055,
          holdMax,
          progress: seedActive ? 1 : 0,
          hold: seedActive ? Math.floor(holdMax * 0.7) : 0,
        });
        c += entry.w.length + 4 + ((h >>> 5) % 9);
      }

      // Natural editorial paragraph rhythm: mostly 2-row line spacing with occasional 3-row section breaks
      rowBand++;
      r += rowBand % 5 === 0 ? 3 : 2;
    }
    this.scan.slots = slots;

    // Independent short vertical scan bands sweeping different heights, speeds, and directions
    const bandCount = Math.max(3, Math.min(6, Math.round(this.rows / 11)));
    const bandH = Math.max(4, Math.min(8, Math.floor(this.rows / Math.max(3, bandCount)) + 1));
    this.scan.bands = Array.from({ length: bandCount }, (_, i) => {
      const bh = hash2d(i + 3, this.rows);
      const dir = i % 3 === 1 ? -1 : 1;
      const speed = dir * (0.28 + ((bh & 7) / 7) * 0.24);
      const r0 = Math.max(1, Math.min(this.rows - bandH - 1, Math.floor(((this.rows - 2) / bandCount) * i) + 1));
      return {
        col: Math.floor(((bh >>> 4) % Math.max(10, this.cols))),
        speed,
        r0,
        r1: Math.min(this.rows - 2, r0 + bandH),
      };
    });
  }

  private stepScan(): void {
    this.buildScan();
    const bands = this.scan.bands;
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i];
      b.col += b.speed;
      const wrappedRight = b.speed > 0 && b.col > this.cols + 4;
      const wrappedLeft = b.speed < 0 && b.col < -4;
      if (wrappedRight || wrappedLeft) {
        b.col = b.speed > 0 ? -3 : this.cols + 3;
        // Shift to a fresh vertical slice on wrap so no band repeats the same strip forever
        const span = Math.max(4, b.r1 - b.r0);
        const maxStart = Math.max(1, this.rows - span - 2);
        const nextR0 = 1 + Math.floor(Math.random() * maxStart);
        b.r0 = nextR0;
        b.r1 = Math.min(this.rows - 2, nextR0 + span);
      }
    }

    const pActive = this.pointer.active;
    const pCol = this.pointer.col;
    const pRow = this.pointer.row;
    const slots = this.scan.slots;

    // Rare spontaneous focus lock anywhere in open margins for calm ambient variety
    if ((this.tick & 15) === 0 && slots.length > 0) {
      const pick = slots[Math.floor(Math.random() * slots.length)];
      if (pick.progress === 0 && pick.hold === 0 && this.clAt(pick.c + 2, pick.r) > 0.35) {
        pick.progress = 0.08;
        pick.hold = pick.holdMax;
      }
    }

    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const midC = s.c + s.word.length * 0.5;
      let triggered = false;
      for (let bi = 0; bi < bands.length; bi++) {
        const b = bands[bi];
        if (s.r >= b.r0 && s.r <= b.r1 && Math.abs(b.col - midC) < 1.3 && Math.random() < 0.45) {
          triggered = true;
          break;
        }
      }
      const dx = (pCol - midC) * 0.55;
      const dy = pRow - s.r;
      const inLens = pActive && dx * dx + dy * dy < 23.04 && this.clAt(Math.round(midC), s.r) > 0.3;

      if (inLens) {
        s.progress = Math.min(1, s.progress + 0.24);
        s.hold = 18;
      } else if (triggered && s.hold === 0 && s.progress === 0) {
        s.progress = 0.08;
        s.hold = s.holdMax;
      } else if (s.progress > 0 && s.progress < 1) {
        s.progress = Math.min(1, s.progress + 0.16);
      } else if (s.hold > 0) {
        s.hold--;
        if (s.hold === 0) s.progress = 0;
      }
    }
  }

  private drawScan(ctx: CanvasRenderingContext2D, p: Palette, atlas: GlyphAtlas | null): void {
    this.buildScan();
    const { cols, rows, clGrid, batcher, cellW, cellH } = this;
    const boost = p.boost;

    // Localized optical reading hairlines (only spanning their own short vertical band)
    for (let bi = 0; bi < this.scan.bands.length; bi++) {
      const b = this.scan.bands[bi];
      const bc = Math.round(b.col);
      if (bc < 1 || bc >= cols - 1) continue;
      const x = bc * cellW;
      const rStart = Math.max(1, b.r0);
      const rEnd = Math.min(rows - 2, b.r1);
      const span = Math.max(1, rEnd - rStart);
      for (let r = rStart; r <= rEnd; r++) {
        const cl = clGrid[r * cols + bc];
        if (cl < 0.15) continue;
        // Soft taper at top/bottom tips of each localized reading band
        const edgeFade = 1 - Math.abs(((r - rStart) / span) * 2 - 1) * 0.65;
        batcher.push((r & 1) === 0 ? CH_COLON : CH_DOT, x, r * cellH, COLOR_GREEN, 0.15 * edgeFade * cl * cl);
      }
    }

    const slots = this.scan.slots;
    for (let si = 0; si < slots.length; si++) {
      const s = slots[si];
      const len = s.word.length;
      if (this.clAt(s.c, s.r) < 0.06 && this.clAt(s.c + len - 1, s.r) < 0.06) continue;

      const resolved = s.progress >= 1;
      const decoding = s.progress > 0 && s.progress < 1;
      const fadeOut = resolved ? Math.min(1, s.hold / 8) : 1;

      if (resolved || decoding) {
        const brAlpha = resolved ? 0.58 * fadeOut : 0.34;
        this.pushDissolvedChar(91, s.c - 1, s.r, s.kind, brAlpha); // '['
        this.pushDissolvedChar(93, s.c + len, s.r, s.kind, brAlpha); // ']'

        const revealCount = Math.floor(s.progress * len);
        for (let i = 0; i < len; i++) {
          const locked = i < revealCount;
          const code = locked
            ? s.word.charCodeAt(i)
            : SCAN_SCRAMBLE.charCodeAt((this.tick + i * 3 + s.c) % SCAN_SCRAMBLE.length);
          this.pushDissolvedChar(code, s.c + i, s.r, locked ? s.kind : COLOR_INK, locked ? 0.72 * fadeOut : 0.3 * boost);
        }
      } else {
        // Varied dormant editorial placeholder textures (ruled, dotted, stippled, segmented)
        const a = s.restAlpha * boost;
        for (let i = 0; i < len; i++) {
          let code = CH_DOT;
          if (s.style === 0) code = CH_DASH;
          else if (s.style === 1) code = (i & 1) === 0 ? CH_DOT : CH_COLON;
          else if (s.style === 2) code = i % 3 === 1 ? CH_DOT : CH_DASH;
          else code = CH_DOT;
          this.pushDissolvedChar(code, s.c + i, s.r, COLOR_INK, a);
        }
      }
    }

    batcher.flush(ctx, p, atlas);
  }

  // =========================================================================
  // 6. TOPO — Dwell topography & isotropic circular elevation contours
  // =========================================================================

  private stepTopo(): void {
    const hills = this.topo.hills;
    // Scale normalized velocity by aspect ratio so physical drift speed stays consistent across window shapes
    const refDim = Math.max(400, Math.min(this.width, this.height));
    const scaleX = refDim / Math.max(1, this.width);
    const scaleY = refDim / Math.max(1, this.height);

    for (let i = 0; i < hills.length; i++) {
      const h = hills[i];
      h.nx += h.vx * scaleX;
      h.ny += h.vy * scaleY;
      if (h.nx < 0.08) {
        h.nx = 0.08;
        h.vx = Math.abs(h.vx);
      } else if (h.nx > 0.92) {
        h.nx = 0.92;
        h.vx = -Math.abs(h.vx);
      }
      if (h.ny < 0.1) {
        h.ny = 0.1;
        h.vy = Math.abs(h.vy);
      } else if (h.ny > 0.9) {
        h.ny = 0.9;
        h.vy = -Math.abs(h.vy);
      }
      h.curAmp = h.amp * (0.88 + 0.14 * Math.sin(this.tick * 0.05 + h.sec * 4));
    }

    const pValid = this.pointer.active && this.clAt(this.pointer.col, this.pointer.row) > 0.3;
    if (pValid) {
      this.topo.cursorHill.col = lerp(this.topo.cursorHill.col || this.pointer.col, this.pointer.col, 0.28);
      this.topo.cursorHill.row = lerp(this.topo.cursorHill.row || this.pointer.row, this.pointer.row, 0.28);
      if (this.pointer.vel < 0.25) {
        this.topo.cursorHill.amp = Math.min(1.05, this.topo.cursorHill.amp + 0.055);
        this.topo.cursorHill.dwellSec = Math.min(9.9, this.topo.cursorHill.dwellSec + 0.1);
      } else {
        this.topo.cursorHill.amp = Math.max(0.25, this.topo.cursorHill.amp * 0.92);
        this.topo.cursorHill.dwellSec = 0;
        this.topo.wake.push({ col: this.pointer.col, row: this.pointer.row, age: 0, maxAge: 14 });
        if (this.topo.wake.length > 10) this.topo.wake.shift();
      }
    } else {
      this.topo.cursorHill.amp *= 0.9;
      if (this.topo.cursorHill.amp < 0.02) {
        this.topo.cursorHill.amp = 0;
        this.topo.cursorHill.dwellSec = 0;
      }
    }

    for (let i = this.topo.wake.length - 1; i >= 0; i--) {
      this.topo.wake[i].age++;
      if (this.topo.wake[i].age > this.topo.wake[i].maxAge) this.topo.wake.splice(i, 1);
    }
  }

  private drawTopo(ctx: CanvasRenderingContext2D, p: Palette, atlas: GlyphAtlas | null): void {
    const { cols, rows, width, height, clGrid, batcher, cellW, cellH, sinC1, cosR1 } = this;
    const boost = p.boost;
    const t = this.tick * 0.04;
    const hills = this.topo.hills;
    const hillCount = cols >= 110 ? hills.length : 4;
    const cursorHill = this.topo.cursorHill;
    const hasCursorHill = cursorHill.amp > 0.02;
    const wake = this.topo.wake;
    const wakeCount = wake.length;

    // Isotropic physical pixel radii so every hill & ripple stays circular at any viewport aspect ratio
    const minDim = Math.max(360, Math.min(width, height));
    const hillHx = this.topoHx;
    const hillHy = this.topoHy;
    const hillInvR2 = this.topoInvR2;
    const hillMaxR = this.topoMaxR;
    for (let hi = 0; hi < hillCount; hi++) {
      const hill = hills[hi];
      const radPx = Math.max(96, Math.min(182, hill.r * minDim * 1.25));
      hillHx[hi] = hill.nx * width;
      hillHy[hi] = hill.ny * height;
      hillInvR2[hi] = 1 / (radPx * radPx);
      hillMaxR[hi] = radPx * 1.88; // sqrt(3.5) ~= 1.871
    }

    const cursorX = cursorHill.col * cellW;
    const cursorY = cursorHill.row * cellH;
    const cursorRadPx = 74;
    const cursorInvR2 = 1 / (cursorRadPx * cursorRadPx);
    const cursorMaxR = cursorRadPx * 1.88;

    const wakeRadPx = 38;
    const wakeInvR2 = 1 / (wakeRadPx * wakeRadPx);
    const wakeMaxR = wakeRadPx * 1.6;

    // Isotropic 1D ambient terrain trig in physical pixels (never stretches with aspect ratio)
    for (let c = 1; c < cols - 1; c++) sinC1[c] = Math.sin(c * cellW * 0.0055 + t);
    for (let r = 1; r < rows - 1; r++) cosR1[r] = Math.cos(r * cellH * 0.0055 - t);

    for (let r = 1; r < rows - 1; r++) {
      const y = r * cellH;
      const cosR = cosR1[r];
      const ro = r * cols;

      const cdy = hasCursorHill ? y - cursorY : 9999;
      const rowNearCursor = hasCursorHill && cdy > -cursorMaxR && cdy < cursorMaxR;
      const cdy2 = cdy * cdy;

      for (let c = 1; c < cols - 1; c++) {
        const cl = clGrid[ro + c];
        if (cl < 0.06) continue;

        const x = c * cellW;
        let h = 0.08 * (sinC1[c] * cosR + 1);

        // True Euclidean circular hill contours in physical pixels
        for (let hi = 0; hi < hillCount; hi++) {
          const maxR = hillMaxR[hi];
          const dy = y - hillHy[hi];
          if (dy > maxR || dy < -maxR) continue;
          const dx = x - hillHx[hi];
          if (dx > maxR || dx < -maxR) continue;
          const d2 = (dx * dx + dy * dy) * hillInvR2[hi];
          if (d2 < 3.5) h += hills[hi].curAmp * fastExpNeg(d2 * 1.9);
        }

        if (rowNearCursor) {
          const dx = x - cursorX;
          if (dx > -cursorMaxR && dx < cursorMaxR) {
            const d2 = (dx * dx + cdy2) * cursorInvR2;
            if (d2 < 3.5) h += cursorHill.amp * fastExpNeg(d2 * 1.5);
          }
        }

        let warm = 0;
        for (let wi = 0; wi < wakeCount; wi++) {
          const wk = wake[wi];
          const dy = y - wk.row * cellH;
          if (dy > wakeMaxR || dy < -wakeMaxR) continue;
          const dx = x - wk.col * cellW;
          if (dx > wakeMaxR || dx < -wakeMaxR) continue;
          const d2 = (dx * dx + dy * dy) * wakeInvR2;
          if (d2 < 2.5) warm += (1 - wk.age / wk.maxAge) * fastExpNeg(d2);
        }

        let code = 0;
        let cid = COLOR_INK;
        let alpha = 0;

        if (warm > 0.34) {
          code = warm > 0.62 ? CH_TILDE : CH_SLASH;
          cid = COLOR_ORANGE;
          alpha = (0.28 + (warm * 0.4 > 0.45 ? 0.45 : warm * 0.4)) * cl;
        } else if (Math.abs(h - 0.84) < 0.048) {
          code = CH_EQ;
          cid = COLOR_GREEN;
          alpha = 0.66 * cl;
        } else if (Math.abs(h - 0.66) < 0.045) {
          code = CH_DASH;
          cid = COLOR_GREEN;
          alpha = 0.44 * cl;
        } else if (Math.abs(h - 0.48) < 0.042) {
          code = CH_COLON;
          cid = COLOR_BLUE;
          alpha = 0.36 * cl;
        } else if (Math.abs(h - 0.3) < 0.038) {
          code = CH_DOT;
          cid = COLOR_INK;
          alpha = 0.24 * cl * boost;
        } else if (h > 0.92) {
          code = CH_PLUS;
          cid = COLOR_GREEN;
          alpha = 0.72 * cl;
        } else if (((c + r) & 3) === 0 && h < 0.28) {
          code = CH_DOT;
          cid = COLOR_INK;
          alpha = 0.07 * cl * boost;
        }

        if (code !== 0) {
          if (cl < 0.34 && code !== CH_DOT) {
            code = CH_DOT;
            alpha *= 0.65;
          }
          batcher.push(code, x, y, cid, alpha * cl);
        }
      }
    }

    batcher.flush(ctx, p, atlas);

    const drawLabel = (cc: number, rr: number, text: string, alpha: number) => {
      const cl = this.clAt(cc + 1, rr);
      if (cl < 0.4 || cc < 2 || cc + text.length >= cols - 2 || rr < 2 || rr >= rows - 2) return;
      const ai = Math.max(1, Math.min(ALPHA_LEVELS - 1, Math.round(alpha * cl * (ALPHA_LEVELS - 1))));
      ctx.fillStyle = p.bg;
      ctx.fillRect(cc * cellW - 1, rr * cellH, cellW * text.length + 2, cellH);
      ctx.fillStyle = p.styles[COLOR_GREEN * ALPHA_LEVELS + ai];
      ctx.fillText(text, cc * cellW, rr * cellH);
    };

    for (let hi = 0; hi < hillCount; hi++) {
      const hill = hills[hi];
      drawLabel(Math.round(hillHx[hi] / cellW) - 1, Math.round(hillHy[hi] / cellH), `${hill.sec.toFixed(1)}s`, 0.56);
    }
    if (cursorHill.amp > 0.45 && cursorHill.dwellSec >= 0.3) {
      drawLabel(
        Math.round(cursorHill.col) - 2,
        Math.round(cursorHill.row),
        `${cursorHill.dwellSec.toFixed(1)}s`,
        0.88,
      );
    }
  }
}

/** Shared singleton engine so LoginScreen -> EntryScreen transitions keep animation state seamlessly. */
let sharedEngine: EntryBackdropEngine | null = null;

export function getSharedBackdropEngine(): EntryBackdropEngine {
  if (!sharedEngine) sharedEngine = new EntryBackdropEngine();
  return sharedEngine;
}
