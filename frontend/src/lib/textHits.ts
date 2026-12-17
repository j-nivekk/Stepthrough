import type { RunTextDetail } from '../types';
import { foldText, searchWords } from './stepText';

/** Finding words in the recognised text of a run and working out where each hit sits on its screenshot. */

/** How wide a letter is, as a share of the size of its type (em). */
export type LetterWidth = (letter: string) => number;

interface LineWidths {
  /** Summed width at each UTF-16 offset in the folded line (length: folded.length + 1). */
  offsets: number[];
  /** Summed width of the whole raw line, including any trailing spaces. */
  total: number;
}

interface IndexedLine {
  raw: string;
  folded: string;
  start: number;
  end: number;
  x: number;
  y: number;
  width: number;
  height: number;
  widthsFor?: LetterWidth;
  widths?: LineWidths | 'whole';
}

export interface StepTextIndex {
  text: string;
  width: number;
  height: number;
  lines: IndexedLine[];
}

export interface RunTextIndex {
  runId: string;
  /** Keyed by candidate id. */
  steps: Map<string, StepTextIndex>;
}

export interface StepHits {
  count: number;
  width: number;
  height: number;
  /** SVG path data for every hit box; empty when the places of the lines are not known. */
  path: string;
}

export interface TextFound {
  runId: string;
  query: string;
  /** Only the steps that have every word looked for. */
  steps: Map<string, StepHits>;
}

const LOWER_I = 'I'.toLocaleLowerCase();
/** Scripts written from right to left (Hebrew, Arabic, Syriac and so on) and their presentation forms. */
const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;

/** The margin the recogniser leaves around the text of a line, as a share of the height of its box. */
const MARGIN = 0.24;
/** The box of a line is at most about as wide as its height times the width of its text in em. Where it is wider than this
 *  many times that, the box is more than the text (a search field with a word in it), so where a word stands is not known. */
const ROOMY = 1.1;

/** Fold a run's text once per fetch so every key press searches plain folded strings. */
export function indexRunText(runId: string, detail: RunTextDetail): RunTextIndex {
  const steps = new Map<string, StepTextIndex>();
  for (const step of detail.steps) {
    const rawLines = step.lines ?? [];
    if (rawLines.length > 0) {
      const lines: IndexedLine[] = [];
      const parts: string[] = [];
      let offset = 0;
      for (const [raw, x, y, width, height] of rawLines) {
        const folded = foldText(raw);
        if (!folded) continue;
        if (parts.length > 0) offset += 1;
        const start = offset;
        const end = start + folded.length;
        lines.push({ raw, folded, start, end, x, y, width, height });
        parts.push(folded);
        offset = end;
      }
      steps.set(step.candidate_id, {
        text: parts.join(' '),
        width: step.width ?? 0,
        height: step.height ?? 0,
        lines,
      });
    } else {
      steps.set(step.candidate_id, {
        text: foldText(step.text ?? ''),
        width: 0,
        height: 0,
        lines: [],
      });
    }
  }
  return { runId, steps };
}

/**
 * Summed letter widths at each offset of the folded line, measured from the letters as shown on screen
 * (capitals are wider than lower case). Kept lazily on the line so later key presses reuse it.
 */
function measureLine(line: IndexedLine, letterWidth: LetterWidth): LineWidths | 'whole' {
  if (line.widthsFor === letterWidth && line.widths !== undefined) {
    return line.widths;
  }
  const widths = computeLineWidths(line.raw, line.folded, letterWidth);
  const roomy = widths !== 'whole' && line.width - 2 * marginOf(line) > ROOMY * widths.total * line.height;
  const result = roomy ? 'whole' : widths;
  line.widthsFor = letterWidth;
  line.widths = result;
  return result;
}

function marginOf(line: IndexedLine): number {
  return Math.min(MARGIN * line.height, line.width / 4);
}

function computeLineWidths(raw: string, folded: string, letterWidth: LetterWidth): LineWidths | 'whole' {
  if (RTL_RE.test(raw)) return 'whole';
  const offsets: number[] = [0];
  let rebuilt = '';
  let sum = 0;
  let started = false;
  let pendingSpace = false;

  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 33 && code <= 126) {
      if (pendingSpace) {
        rebuilt += ' ';
        offsets.push(sum);
        pendingSpace = false;
      }
      started = true;
      const ch = raw[i];
      const lower = code >= 65 && code <= 90 ? (code === 73 ? LOWER_I : String.fromCharCode(code + 32)) : ch;
      rebuilt += lower;
      sum += Math.max(0, letterWidth(ch));
      offsets.push(sum);
      continue;
    }
    if (code === 32 || (code >= 9 && code <= 13)) {
      sum += Math.max(0, letterWidth(raw[i]));
      if (!started) offsets[0] = sum;
      else pendingSpace = true;
      continue;
    }
    const cp = raw.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    if (cp > 0xffff) i++;
    const part = ch.normalize('NFKD').replace(/\p{M}+/gu, '').toLocaleLowerCase();
    if (!part) continue;
    const stepW = Math.max(0, letterWidth(ch)) / part.length;
    for (let j = 0; j < part.length; j++) {
      const unit = part[j];
      if (/\s/.test(unit)) {
        sum += stepW;
        if (!started) offsets[0] = sum;
        else pendingSpace = true;
      } else {
        if (pendingSpace) {
          rebuilt += ' ';
          offsets.push(sum);
          pendingSpace = false;
        }
        started = true;
        rebuilt += unit;
        sum += stepW;
        offsets.push(sum);
      }
    }
  }

  if (rebuilt !== folded || sum <= 0 || offsets.length !== folded.length + 1) {
    return 'whole';
  }
  return { offsets, total: sum };
}

/** One hit box inside a line, as SVG path data. */
function boxPath(line: IndexedLine, localStart: number, localEnd: number, letterWidth: LetterWidth): string {
  const widths = measureLine(line, letterWidth);
  const y = Math.floor(line.y);
  const h = Math.max(1, Math.ceil(line.y + line.height) - y);
  let left: number;
  let right: number;
  if (widths === 'whole') {
    left = Math.floor(line.x);
    right = Math.ceil(line.x + line.width);
  } else {
    const margin = marginOf(line);
    const inner = line.width - 2 * margin;
    const before = widths.offsets[localStart];
    const upTo = widths.offsets[localEnd];
    left = Math.floor(line.x + margin + (before / widths.total) * inner);
    right = Math.ceil(line.x + margin + (upTo / widths.total) * inner);
  }
  const w = Math.max(1, right - left);
  return `M${left} ${y}h${w}v${h}h-${w}z`;
}

/** Merge spans that overlap (never ones that only touch), so "set settings" counts the letters once. */
function mergeOverlapping(spans: Array<[number, number]>): Array<[number, number]> {
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [spans[0]];
  for (let i = 1; i < spans.length; i++) {
    const [start, end] = spans[i];
    const last = merged[merged.length - 1];
    if (start < last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

/**
 * Steps that have every word looked for, with how many hits each has and an SVG path for their boxes.
 * Returns null when nothing is looked for or there is no index yet.
 */
export function findText(index: RunTextIndex | undefined, query: string, letterWidth: LetterWidth): TextFound | null {
  const words = searchWords(query);
  if (!words.length || !index) return null;
  const uniqueWords = words.length > 1 ? [...new Set(words)] : words;
  const steps = new Map<string, StepHits>();

  stepLoop: for (const [candidateId, step] of index.steps) {
    const text = step.text;
    if (!text) continue;

    // Bail out before collecting spans if any word is missing.
    for (let w = 0; w < uniqueWords.length; w++) {
      if (text.indexOf(uniqueWords[w]) === -1) continue stepLoop;
    }

    const spans: Array<[number, number]> = [];
    for (let w = 0; w < uniqueWords.length; w++) {
      const word = uniqueWords[w];
      let at = text.indexOf(word);
      while (at !== -1) {
        spans.push([at, at + word.length]);
        at = text.indexOf(word, at + 1);
      }
    }

    const merged = spans.length > 1 ? mergeOverlapping(spans) : spans;
    const hasPlaces = step.lines.length > 0 && step.width > 0 && step.height > 0;
    if (!hasPlaces) {
      steps.set(candidateId, { count: merged.length, width: 0, height: 0, path: '' });
      continue;
    }

    let path = '';
    const lines = step.lines;
    let lineIndex = 0;
    for (let s = 0; s < merged.length; s++) {
      const [spanStart, spanEnd] = merged[s];
      if (lineIndex < lines.length && lines[lineIndex].end <= spanStart) {
        let lo = lineIndex + 1;
        let hi = lines.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (lines[mid].end <= spanStart) lo = mid + 1;
          else hi = mid;
        }
        lineIndex = lo;
      }
      let idx = lineIndex;
      while (idx < lines.length && lines[idx].start < spanEnd) {
        const line = lines[idx];
        const localStart = Math.max(spanStart, line.start) - line.start;
        const localEnd = Math.min(spanEnd, line.end) - line.start;
        if (localStart < localEnd) {
          path += boxPath(line, localStart, localEnd, letterWidth);
        }
        lineIndex = line.end <= spanEnd ? idx + 1 : idx;
        idx++;
      }
    }

    steps.set(candidateId, { count: merged.length, width: step.width, height: step.height, path });
  }

  return { runId: index.runId, query: query.trim(), steps };
}
