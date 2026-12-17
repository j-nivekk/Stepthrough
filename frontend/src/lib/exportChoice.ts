import type { ActionItem } from '../components/ActionMenu';
import type { ExportMode, ExportPart, RunText } from '../types';

export const EXPORT_PARTS: readonly ExportPart[] = ['codebook', 'pathway', 'images', 'text', 'json'];
export const EXPORT_PARTS_STORAGE_KEY = 'stepthrough.export-parts';

export type ExportPartsSelection = Record<ExportPart, boolean>;

export interface ExportPartMeta {
  part: ExportPart;
  label: string;
  description: string;
  /** The kinds of file it puts in the zip, as file name endings. */
  fileTypes: string;
  disabledDescription?: string;
  leftOutLabel: string;
}

export const EXPORT_PART_LIST: readonly ExportPartMeta[] = [
  {
    part: 'codebook',
    label: 'codebook',
    description: 'dimensions, tags and descriptions',
    fileTypes: '.csv',
    disabledDescription: 'no coding scheme yet',
    leftOutLabel: 'codebook',
  },
  {
    part: 'pathway',
    label: 'pathway tables',
    description: 'screens, moves and phases',
    fileTypes: '.csv',
    leftOutLabel: 'pathway tables',
  },
  {
    part: 'images',
    label: 'screenshots',
    description: 'one per step',
    fileTypes: '.png',
    leftOutLabel: 'screenshots',
  },
  {
    part: 'text',
    label: 'text on the screens',
    description: 'text columns and page xml',
    fileTypes: '.csv .xml',
    disabledDescription: 'no text was read',
    leftOutLabel: 'text',
  },
  {
    part: 'json',
    label: 'data for scripts',
    description: 'the same data, with settings',
    fileTypes: '.json',
    leftOutLabel: 'json',
  },
];

const LEFT_OUT_LABEL: Record<ExportPart, string> = {
  codebook: 'codebook',
  pathway: 'pathway tables',
  images: 'screenshots',
  text: 'text',
  json: 'json',
};

export function defaultExportParts(): ExportPartsSelection {
  return {
    codebook: true,
    pathway: true,
    images: true,
    text: true,
    json: true,
  };
}

export function tablesOnlyExportParts(): ExportPartsSelection {
  return {
    codebook: true,
    pathway: true,
    images: false,
    text: false,
    json: false,
  };
}

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Read the kept export parts from storage; any missing, odd or invalid value falls back to ticked. */
export function loadExportParts(storage: StorageLike | null = defaultStorage()): ExportPartsSelection {
  const defaults = defaultExportParts();
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(EXPORT_PARTS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const record = parsed as Record<string, unknown>;
    const next = { ...defaults };
    for (const part of EXPORT_PARTS) {
      if (typeof record[part] === 'boolean') {
        next[part] = record[part];
      }
    }
    return next;
  } catch {
    return defaults;
  }
}

export function saveExportParts(parts: ExportPartsSelection, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    const clean: ExportPartsSelection = {
      codebook: Boolean(parts.codebook),
      pathway: Boolean(parts.pathway),
      images: Boolean(parts.images),
      text: Boolean(parts.text),
      json: Boolean(parts.json),
    };
    storage.setItem(EXPORT_PARTS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // storage can be unavailable (private window, blocked site data); the choice still works for this visit
  }
}

export function isEverythingSelected(parts: ExportPartsSelection): boolean {
  return EXPORT_PARTS.every((part) => parts[part]);
}

export function isTablesOnlySelected(parts: ExportPartsSelection): boolean {
  return parts.codebook && parts.pathway && !parts.images && !parts.text && !parts.json;
}

/** What to send as `include` in POST /runs/{id}/export: undefined when everything is ticked. */
export function exportIncludeForRequest(parts: ExportPartsSelection): ExportPart[] | undefined {
  if (isEverythingSelected(parts)) return undefined;
  return EXPORT_PARTS.filter((part) => parts[part]);
}

export function leftOutParts(parts: ExportPartsSelection): ExportPart[] {
  return EXPORT_PARTS.filter((part) => !parts[part]);
}

/** Plain-language summary of what was left out, e.g. "without screenshots and text", or empty when nothing was. */
export function formatLeftOut(parts: ExportPartsSelection): string {
  const missing = leftOutParts(parts).map((part) => LEFT_OUT_LABEL[part]);
  if (!missing.length) return '';
  if (missing.length === 1) return `without ${missing[0]}`;
  return `without ${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`;
}

/** The left-out parts that this run could have had, in plain words, for the sign on the export button: an unticked
 *  codebook or text leaves nothing out of a run without a coding scheme or without screen text. */
export function leftOutOfRun(
  parts: ExportPartsSelection,
  { hasDimensions, hasText }: { hasDimensions: boolean; hasText: boolean },
): string {
  return formatLeftOut({ ...parts, codebook: parts.codebook || !hasDimensions, text: parts.text || !hasText });
}

export function formatExportMessage(base: string, parts: ExportPartsSelection): string {
  const leftOut = formatLeftOut(parts);
  return leftOut ? `${base}, ${leftOut}` : base;
}

/** Whether a run has any screen text (read, earlier or still being read). */
export function runHasReadableText(text: RunText | null | undefined): boolean {
  return Boolean(text && (text.read > 0 || text.earlier > 0 || text.waiting > 0));
}

/** Vertical scroll delta (in pixels) needed to bring both the export button and the open menu into view,
 *  leaving room below the fixed top bar (`topInset`) and below the menu (`bottomMargin`). */
export function exportMenuScrollDelta(
  trigger: { top: number; bottom: number },
  popover: { top: number; bottom: number },
  viewportHeight: number,
  topInset: number,
  bottomMargin = 12,
): number {
  const groupTop = Math.min(trigger.top, popover.top);
  const groupBottom = Math.max(trigger.bottom, popover.bottom);
  const maxBottom = viewportHeight - bottomMargin;
  if (groupTop < topInset) {
    return groupTop - topInset;
  }
  if (groupBottom > maxBottom) {
    const needed = groupBottom - maxBottom;
    const upwardRoom = Math.max(0, groupTop - topInset);
    return Math.min(needed, upwardRoom);
  }
  return 0;
}

export interface ExportSubmenuOptions {
  canExportAccepted: boolean;
  canExportAll?: boolean;
  exportPending: boolean;
  hasDimensions: boolean;
  onExportRun: (mode: ExportMode) => void;
  onDownloadCodebook: () => void;
  onDownloadPathwayTables: () => void;
  onChooseExport: () => void;
  canDownloadPathwayFigure?: boolean;
  onDownloadPathwayFigure?: (format: 'png' | 'svg') => void;
}

/** Shared export submenu for both a task in the tasks panel and the open run in the menu bar. */
export function buildExportSubmenuItems({
  canExportAccepted,
  canExportAll = true,
  exportPending,
  hasDimensions,
  onExportRun,
  onDownloadCodebook,
  onDownloadPathwayTables,
  onChooseExport,
  canDownloadPathwayFigure = false,
  onDownloadPathwayFigure,
}: ExportSubmenuOptions): ActionItem[] {
  const items: ActionItem[] = [
    {
      label: 'accepted steps',
      disabled: !canExportAccepted || exportPending,
      hint: !canExportAccepted ? 'none' : undefined,
      run: () => onExportRun('accepted'),
    },
    {
      label: 'all steps',
      disabled: !canExportAll || exportPending,
      run: () => onExportRun('all'),
    },
    {
      label: 'codebook',
      divider: true,
      disabled: !hasDimensions,
      hint: !hasDimensions ? 'none' : undefined,
      run: () => onDownloadCodebook(),
    },
    {
      label: 'pathway tables',
      disabled: !canExportAccepted,
      hint: !canExportAccepted ? 'none' : undefined,
      run: () => onDownloadPathwayTables(),
    },
  ];
  if (canDownloadPathwayFigure && onDownloadPathwayFigure) {
    items.push(
      {
        label: 'pathway figure (png)',
        run: () => onDownloadPathwayFigure('png'),
      },
      {
        label: 'pathway figure (svg)',
        run: () => onDownloadPathwayFigure('svg'),
      },
    );
  }
  items.push({
    label: 'choose…',
    divider: true,
    disabled: !canExportAll || exportPending,
    run: () => onChooseExport(),
  });
  return items;
}
