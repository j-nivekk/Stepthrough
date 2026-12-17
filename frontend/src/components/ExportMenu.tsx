import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { MENUBAR_HEIGHT } from './AppMenuBar';
import { scrollMotion } from '../lib/commandRun';
import {
  EXPORT_PART_LIST,
  defaultExportParts,
  exportMenuScrollDelta,
  isEverythingSelected,
  isTablesOnlySelected,
  leftOutOfRun,
  runHasReadableText,
  tablesOnlyExportParts,
  type ExportPartsSelection,
} from '../lib/exportChoice';
import { lowerOutsideQuotes } from '../lib/formatters';
import { EARLIER_TEXT } from '../lib/stepText';
import { isCommandBarInput, normalizeZipFilename } from '../lib/utils';
import type { ExportMode, ExportPart, RunText } from '../types';

export interface ExportMenuProps {
  canExportAccepted: boolean;
  canExportAll: boolean;
  exportNameDraft: string;
  exportParts: ExportPartsSelection;
  exportRunPending: boolean;
  hasDimensions: boolean;
  lastExportLabel: string | null;
  menuRef: RefObject<HTMLDivElement | null>;
  onChangeExportName: (value: string) => void;
  onChangeExportParts: (next: ExportPartsSelection) => void;
  onClose: () => void;
  onExport: (mode: ExportMode) => Promise<unknown>;
  onToggle: () => void;
  open: boolean;
  runText: RunText;
}

/**
 * Popover menu under the review bar's export button: file name, accepted/all switch,
 * persisted checkboxes for optional parts, text-reading notices, and a single export zip button.
 */
export function ExportMenu({
  canExportAccepted,
  canExportAll,
  exportNameDraft,
  exportParts,
  exportRunPending,
  hasDimensions,
  lastExportLabel,
  menuRef,
  onChangeExportName,
  onChangeExportParts,
  onClose,
  onExport,
  onToggle,
  open,
  runText,
}: ExportMenuProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const [mode, setMode] = useState<ExportMode>(() => (canExportAccepted ? 'accepted' : 'all'));
  const [errorMessage, setErrorMessage] = useState('');
  const wasOpenRef = useRef(false);
  const restoreTriggerFocusRef = useRef(false);

  // Reset default step choice, clear old errors, focus without jumping, and scroll just enough to show the whole menu.
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    restoreTriggerFocusRef.current = false;
    setMode(canExportAccepted ? 'accepted' : 'all');
    setErrorMessage('');
    const frame = window.requestAnimationFrame(() => {
      nameInputRef.current?.focus({ preventScroll: true });
      const trigger = triggerRef.current;
      const popover = popoverRef.current;
      if (!trigger || !popover) return;
      const triggerRect = trigger.getBoundingClientRect();
      const popoverRect = popover.getBoundingClientRect();
      // Account for panel-drop's initial -4px translateY by also checking resting bottom from offsetHeight.
      const restingBottom = Math.max(popoverRect.bottom, triggerRect.bottom + 10 + popover.offsetHeight);
      const delta = exportMenuScrollDelta(
        triggerRect,
        { top: popoverRect.top, bottom: restingBottom },
        window.innerHeight,
        MENUBAR_HEIGHT + 12,
        12,
      );
      if (Math.abs(delta) > 0.5) {
        window.scrollBy({ top: delta, behavior: scrollMotion() });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [canExportAccepted, open]);

  // If accepted steps disappear while the menu is open (e.g. shared account), fall back to all steps.
  useEffect(() => {
    if (open && mode === 'accepted' && !canExportAccepted) {
      setMode('all');
    }
  }, [canExportAccepted, mode, open]);

  // Return focus to the export button after a successful export once it is enabled again, unless focus moved elsewhere.
  useEffect(() => {
    if (!restoreTriggerFocusRef.current || open || exportRunPending) return;
    restoreTriggerFocusRef.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || menuRef.current?.contains(active)) {
      triggerRef.current?.focus();
    }
  }, [exportRunPending, menuRef, open]);

  // Escape closes the menu and returns focus to the export button.
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || isCommandBarInput(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [onClose, open]);

  const hasText = runHasReadableText(runText);
  const resolvedPreview = normalizeZipFilename(exportNameDraft);
  const leftOut = leftOutOfRun(exportParts, { hasDimensions, hasText });
  const everythingSelected = isEverythingSelected(exportParts);
  const tablesOnlySelected = isTablesOnlySelected(exportParts);
  const canSubmit = !exportRunPending && (mode === 'accepted' ? canExportAccepted : canExportAll);

  function togglePart(part: ExportPart) {
    onChangeExportParts({ ...exportParts, [part]: !exportParts[part] });
  }

  async function submitExport() {
    if (!canSubmit) return;
    setErrorMessage('');
    try {
      await onExport(mode);
      const active = document.activeElement;
      if (!active || active === document.body || menuRef.current?.contains(active)) {
        restoreTriggerFocusRef.current = true;
      }
      onClose();
    } catch (error) {
      const detail = error instanceof Error ? lowerOutsideQuotes(error.message) : 'could not export the run.';
      setErrorMessage(detail);
    }
  }

  function handleNameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submitExport();
    }
  }

  return (
    <div className="candidate-export-shell" ref={menuRef}>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className="analysis-pill success"
        disabled={!canExportAll || exportRunPending}
        onClick={onToggle}
        ref={triggerRef}
        title={leftOut ? `exports ${leftOut}` : undefined}
        type="button"
      >
        {exportRunPending ? 'exporting…' : 'export'}
        {leftOut ? (
          <>
            <span className="sr-only">, {leftOut}</span>
            <span aria-hidden="true" className="export-left-out-sign" />
          </>
        ) : null}
      </button>
      {open ? (
        <div aria-label="export run" className="candidate-export-popover" ref={popoverRef} role="dialog">
          <div className="export-menu-body">
            <div className="candidate-export-name-stack">
              <label className="candidate-export-name-wrap">
                <span className="sr-only">export zip name</span>
                <input
                  aria-label="export zip name"
                  className="candidate-export-name-field"
                  onChange={(event) => onChangeExportName(event.target.value)}
                  onKeyDown={handleNameKeyDown}
                  placeholder="file name (optional)"
                  ref={nameInputRef}
                  value={exportNameDraft}
                />
                <span className="candidate-export-name-suffix">.zip</span>
              </label>
              <span className="candidate-export-name-preview">
                {resolvedPreview ? `→ ${resolvedPreview}` : '→ named by the server'}
              </span>
            </div>

            <div aria-label="which steps to export" className="coding-scheme-mode-switch export-menu-mode-switch" role="group">
              <button
                aria-pressed={mode === 'accepted'}
                className={`coding-scheme-mode-btn export-menu-mode-btn${mode === 'accepted' ? ' active' : ''}`}
                disabled={!canExportAccepted || exportRunPending}
                onClick={() => setMode('accepted')}
                type="button"
              >
                accepted steps
              </button>
              <button
                aria-pressed={mode === 'all'}
                className={`coding-scheme-mode-btn export-menu-mode-btn${mode === 'all' ? ' active' : ''}`}
                disabled={!canExportAll || exportRunPending}
                onClick={() => setMode('all')}
                type="button"
              >
                all steps
              </button>
            </div>

            <div className="export-menu-section">
              <div className="export-menu-section-head">
                <span className="export-menu-section-title">include</span>
                <span className="export-menu-presets">
                  <button
                    className={`analysis-task-link subtle export-menu-preset${everythingSelected ? ' is-current' : ''}`}
                    disabled={exportRunPending}
                    onClick={() => onChangeExportParts(defaultExportParts())}
                    type="button"
                  >
                    everything
                  </button>
                  <button
                    className={`analysis-task-link subtle export-menu-preset${tablesOnlySelected ? ' is-current' : ''}`}
                    disabled={exportRunPending}
                    onClick={() => onChangeExportParts(tablesOnlyExportParts())}
                    type="button"
                  >
                    tables only
                  </button>
                </span>
              </div>

              <div className="export-menu-parts">
                <label className="export-menu-part is-disabled">
                  <input checked disabled readOnly type="checkbox" />
                  <span className="export-menu-part-copy">
                    <span className="export-menu-part-label">steps</span>
                    <span className="export-menu-part-desc">one row per step, always included</span>
                  </span>
                  <span className="export-menu-part-type">.csv</span>
                </label>

                {EXPORT_PART_LIST.map((item) => {
                  const unavailable =
                    (item.part === 'codebook' && !hasDimensions) ||
                    (item.part === 'text' && !hasText);
                  const disabled = unavailable || exportRunPending;
                  const desc = unavailable && item.disabledDescription ? item.disabledDescription : item.description;
                  return (
                    <label className={`export-menu-part${unavailable ? ' is-disabled' : ''}`} key={item.part}>
                      <input
                        checked={exportParts[item.part]}
                        disabled={disabled}
                        onChange={() => togglePart(item.part)}
                        type="checkbox"
                      />
                      <span className="export-menu-part-copy">
                        <span className="export-menu-part-label">{item.label}</span>
                        <span className="export-menu-part-desc">{desc}</span>
                      </span>
                      <span className="export-menu-part-type">{item.fileTypes}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            {runText.waiting > 0 || runText.earlier > 0 || lastExportLabel ? (
              <div className="export-menu-notes">
                {runText.waiting > 0 ? (
                  <span className="analysis-export-status">
                    text is still being read: {runText.waiting} to go
                  </span>
                ) : runText.earlier > 0 ? (
                  <span className="analysis-export-status" title={EARLIER_TEXT}>
                    text read by an earlier version
                  </span>
                ) : null}
                {lastExportLabel ? <span className="analysis-export-status">{lastExportLabel}</span> : null}
              </div>
            ) : null}
          </div>

          <div className="export-menu-footer">
            {errorMessage ? (
              <p className="export-menu-error" role="alert">
                {errorMessage}
              </p>
            ) : null}
            <button
              className="analysis-pill success export-menu-submit"
              disabled={!canSubmit}
              onClick={() => void submitExport()}
              type="button"
            >
              {exportRunPending ? 'exporting…' : 'export zip'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
