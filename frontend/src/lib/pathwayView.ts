/** How the pathway of a run is shown; kept per browser. */
import { defaultPathwayFigureOptions, type PathwayFigureOptions, type PathwayNotesPlacement } from './pathwayFigure';
import type { PathwayTagsDisplay } from './pathwayTags';
import type { PathwayDetail } from '../types';

export interface PathwayView extends PathwayFigureOptions {
  detail: PathwayDetail;
  /** Scale of the figure on the page; `null` (the default) fits it to the width of the page. */
  zoom: number | null;
  /** The dimensions whose tags are left out, by id: those of every project this browser showed. */
  hiddenDimensions: string[];
}

export const PATHWAY_ZOOM_MIN = 0.25;
export const PATHWAY_ZOOM_MAX = 1.5;

const STORAGE_KEY = 'stepthrough.pathway-view.v1';
const NOTES: PathwayNotesPlacement[] = ['under', 'key', 'hidden'];
const TAGS: PathwayTagsDisplay[] = ['shorthand', 'names', 'hidden'];
/** So that the dimensions of long gone projects do not pile up. */
const HIDDEN_DIMENSIONS_MAX = 200;

export const defaultPathwayView: PathwayView = { ...defaultPathwayFigureOptions, detail: 'screens', zoom: null, hiddenDimensions: [] };

export function clampPathwayZoom(value: number): number {
  return Math.min(PATHWAY_ZOOM_MAX, Math.max(PATHWAY_ZOOM_MIN, Math.round(value * 100) / 100));
}

export function loadPathwayView(): PathwayView {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const stored = raw ? (JSON.parse(raw) as Partial<PathwayView> | null) : null;
    if (!stored) return { ...defaultPathwayView };
    return {
      detail: stored.detail === 'steps' ? 'steps' : 'screens',
      notes: NOTES.includes(stored.notes as PathwayNotesPlacement) ? (stored.notes as PathwayNotesPlacement) : 'under',
      times: stored.times !== false,
      caption: stored.caption !== false,
      countDetours: stored.countDetours !== false,
      tags: TAGS.includes(stored.tags as PathwayTagsDisplay) ? (stored.tags as PathwayTagsDisplay) : 'shorthand',
      hiddenDimensions: Array.isArray(stored.hiddenDimensions)
        ? stored.hiddenDimensions.filter((id) => typeof id === 'string').slice(-HIDDEN_DIMENSIONS_MAX)
        : [],
      zoom: typeof stored.zoom === 'number' && Number.isFinite(stored.zoom) ? clampPathwayZoom(stored.zoom) : null,
    };
  } catch {
    return { ...defaultPathwayView };
  }
}

export function savePathwayView(view: PathwayView): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(view));
  } catch {
    // storage can be unavailable (private window, blocked site data); the view still works for this visit
  }
}

/** The tags a pathway has to show: whether any of its dimensions has a shorthand, and the ids of those dimensions. */
export interface PathwayTagsInUse {
  shorthand: boolean;
  dimensions: readonly string[];
}

/** What the display button says: what the figure shows differently from how it starts, or "default". */
export function pathwayDisplaySummary(view: PathwayView, hasDetours: boolean, tags?: PathwayTagsInUse): string {
  const changed: string[] = [];
  if (view.notes !== defaultPathwayView.notes) {
    changed.push(view.notes === 'key' ? 'notes in a key' : view.notes === 'hidden' ? 'no notes' : 'notes under screens');
  }
  if (tags?.dimensions.length) {
    const left = tags.dimensions.filter((id) => view.hiddenDimensions.includes(id)).length;
    if (view.tags === 'hidden' || left === tags.dimensions.length) changed.push('no tags');
    else {
      if (view.tags === 'names' && tags.shorthand) changed.push('tags without shorthand');
      if (left) changed.push('some tags left out');
    }
  }
  if (hasDetours && view.countDetours !== defaultPathwayView.countDetours) {
    changed.push(view.countDetours ? 'detours counted' : 'detours left out');
  }
  if (view.times !== defaultPathwayView.times) changed.push(view.times ? 'times' : 'no times');
  if (view.caption !== defaultPathwayView.caption) changed.push(view.caption ? 'title and legend' : 'no title or legend');
  if (!changed.length) return 'default';
  return changed.length > 2 ? `${changed.length} changes` : changed.join(', ');
}
