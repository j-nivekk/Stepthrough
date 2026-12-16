// Pure formatting for a step's details and detection scores (shown in components/StepScores.tsx).
// Descriptions follow _ENGINE_NOTES in backend/app/services/export.py and the detection code.

import type { CandidateFrame, PathwayScreen } from '../types';

export interface StepDetailRow {
  label: string;
  value: string;
  title: string;
  /** Tooltip for the clickable screen value when it opens the pathway. */
  linkTitle?: string;
  /** True when the value opens the step's screen in the pathway. */
  opensPathway?: boolean;
  tone?: 'accepted' | 'rejected';
}

export interface StepDetailContext {
  /** Immutable detector number when the step is accepted (from reviewNumbers). */
  candidateIndex?: number;
  /** Pathway screen this accepted step belongs to, if the pathway is ready. */
  screen?: Pick<PathwayScreen, 'index' | 'title'>;
}

/** Identity rows shown above the detection scores in the step details popover. */
export function stepDetailRows(
  candidate: Pick<CandidateFrame, 'status'>,
  context: StepDetailContext = {},
): StepDetailRow[] {
  const rows: StepDetailRow[] = [
    {
      label: 'status',
      value: candidate.status,
      title: 'review decision for this step',
      ...(candidate.status === 'accepted' || candidate.status === 'rejected' ? { tone: candidate.status } : {}),
    },
  ];
  if (candidate.status === 'accepted' && context.candidateIndex !== undefined) {
    rows.push({
      label: 'candidate',
      value: String(context.candidateIndex),
      title: 'fixed detector number that stays the same when other steps are rejected',
    });
  }
  if (candidate.status === 'accepted' && context.screen) {
    const extra = context.screen.title !== `Screen ${context.screen.index}` ? `, ${context.screen.title}` : '';
    rows.push({
      label: 'screen',
      value: String(context.screen.index),
      title: 'screen in the pathway, click to open',
      linkTitle: `screen ${context.screen.index}${extra} in the pathway, click to open`,
      opensPathway: true,
    });
  }
  return rows;
}

export interface StepScoreRow {
  label: string;
  value: string;
  title: string;
  tone?: 'info' | 'warning';
}

export function hasFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function formatSigned(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}`;
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}

/** Detection score rows for one step: name, formatted value, plain-words title, and accent tone. */
export function stepScoreRows(candidate: CandidateFrame): StepScoreRow[] {
  const rows: StepScoreRow[] = [
    {
      label: 'change',
      value: candidate.scene_score.toFixed(2),
      title: 'share of the screen that changed into this step',
      tone: 'info',
    },
  ];

  const breakdown = candidate.score_breakdown;
  if (breakdown) {
    rows.push({
      label: 'visual',
      value: breakdown.visual.toFixed(2),
      title: 'share of the 24 × 24 screen grid that changed visually',
      tone: 'info',
    });

    if (candidate.text_state === 'read') {
      rows.push({
        label: 'text',
        value: breakdown.text.toFixed(2),
        title: 'share of recognised words that changed from the previous step',
        tone: 'info',
      });
    }

    rows.push({
      label: 'motion',
      value: breakdown.motion.toFixed(2),
      title: 'vertical content movement into this step, as a share of screen height',
      tone: 'warning',
    });

    if (breakdown.transition_type) {
      rows.push({
        label: 'type',
        value: breakdown.transition_type,
        title: 'how the step was reached, as labelled by the detector',
        tone: 'info',
      });
    }

    if (hasFiniteNumber(breakdown.chrome_change)) {
      rows.push({
        label: 'chrome',
        value: breakdown.chrome_change.toFixed(2),
        title: 'visual change in the outer bars and frame of the screen',
        tone: 'info',
      });
    }

    if (hasFiniteNumber(breakdown.content_change)) {
      rows.push({
        label: 'content',
        value: breakdown.content_change.toFixed(2),
        title: 'visual change in the main content area of the screen',
        tone: 'info',
      });
    }

    if (hasFiniteNumber(breakdown.scroll_dy)) {
      rows.push({
        label: 'scroll y',
        value: formatSigned(breakdown.scroll_dy),
        title: 'vertical content shift into this step in pixels (negative is up)',
        tone: 'warning',
      });
    }

    if (hasFiniteNumber(breakdown.scroll_confidence)) {
      rows.push({
        label: 'scroll conf',
        value: breakdown.scroll_confidence.toFixed(2),
        title: 'how sure the detector was of the content shift (0 to 1)',
        tone: 'warning',
      });
    }

    if (hasFiniteNumber(breakdown.dwell_before_ms)) {
      rows.push({
        label: 'dwell before',
        value: formatSeconds(breakdown.dwell_before_ms),
        title: 'how long the previous screen stayed still before this change',
        tone: 'info',
      });
    }

    if (hasFiniteNumber(breakdown.dwell_after_ms)) {
      rows.push({
        label: breakdown.grouped_states != null ? 'on screen' : 'dwell after',
        value: formatSeconds(breakdown.dwell_after_ms),
        title: "how long this step's screen stayed on screen",
        tone: 'info',
      });
    }

    if (hasFiniteNumber(breakdown.grouped_states) && breakdown.grouped_states > 1) {
      rows.push({
        label: 'grouped',
        value: `${breakdown.grouped_states} states`,
        title: 'stable screens merged into this step (typing burst or merged scroll stops)',
        tone: 'info',
      });
    }

    rows.push({
      label: 'changed regions',
      value: String(breakdown.changed_regions.length),
      title: 'separate areas that changed into this step (up to 6)',
    });
  }

  if (hasFiniteNumber(candidate.similarity_distance)) {
    rows.push({
      label: 'similarity',
      value: candidate.similarity_distance.toFixed(2),
      title: 'visual distance to the closest earlier screenshot (0 is identical)',
      tone: 'warning',
    });
  }

  return rows;
}
