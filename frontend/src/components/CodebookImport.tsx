import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import { ApiError, checkCodebook, downloadCodebookTemplate, importCodebook } from '../api';
import {
  blockedDifferenceText,
  checkSummaryLine,
  choosableDifferences,
  describeDifferenceLabel,
  describeFilled,
  describeMissing,
  describeNewDimension,
  describeNewTags,
  formatDifferenceValue,
  formatImportedStatus,
  formatProblem,
  isFileReadError,
  noChangesMessage,
  reconcileChoices,
  renamedHint,
  wouldImportChange,
} from '../lib/codebook';
import { lowerOutsideQuotes } from '../lib/formatters';
import type { CodebookCheck, CodingScheme } from '../types';

export interface CodebookImportProps {
  projectId: string;
  /** The coding scheme the codebook goes into; null for the project's first (made by the import when it has none). */
  schemeId: string | null;
  /** For a new scheme made from the codebook: makes it (or renames it, for another file) before a file is checked,
   *  and gives its id, which the check and the import then go to in place of `schemeId`. */
  prepareScheme?: (file: File) => Promise<string>;
  dialogRef: RefObject<HTMLDivElement | null>;
  /** Back to the scheme, after "cancel" as well as after an import. */
  onLeave: () => void;
  /** The scheme has the file's dimensions and tags now; also called when this view was left while it was saved. */
  onImported: (scheme: CodingScheme, status: string) => Promise<void> | void;
  /** While an import is being saved: leaving then does not undo what it is saved into. */
  onImportingChange?: (importing: boolean) => void;
  onSchemeRefusal: (projectId: string, schemeId?: string | null) => void;
}

type ImportViewState =
  | { kind: 'choose' }
  | { kind: 'problems'; file: File; check: CodebookCheck }
  | { kind: 'check'; file: File; check: CodebookCheck; recheckedNotice: boolean; schemeId: string | null };

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? lowerOutsideQuotes(error.message) : fallback;
}

/**
 * CSV codebook import flow rendered inside CodingSchemeDialog in place of the scheme editor body and footer.
 * Guides the user through choosing a CSV, fixing any file problems, or reviewing and choosing differences
 * before anything is written to the project.
 */
export function CodebookImport({
  projectId,
  schemeId,
  prepareScheme,
  dialogRef,
  onLeave,
  onImported,
  onImportingChange,
  onSchemeRefusal,
}: CodebookImportProps) {
  const chooseButtonRef = useRef<HTMLButtonElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const importingRef = useRef(false);
  const resultRef = useRef<HTMLParagraphElement | null>(null);
  const dragDepthRef = useRef(0);

  const [state, setState] = useState<ImportViewState>({ kind: 'choose' });
  const [useFileKeys, setUseFileKeys] = useState<Set<string>>(() => new Set());
  const [checkingName, setCheckingName] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  // Read when a file comes, so that a new function from the dialog does not set up the drop handling again.
  const targetRef = useRef({ prepareScheme, schemeId });
  targetRef.current = { prepareScheme, schemeId };

  useEffect(() => {
    mountedRef.current = true;
    const frame = window.requestAnimationFrame(() => {
      chooseButtonRef.current?.focus();
    });
    return () => {
      mountedRef.current = false;
      window.cancelAnimationFrame(frame);
    };
  }, []);

  // The choose area makes way for what was found in the file, so the focus goes there too, and back with it.
  useEffect(() => {
    const target = state.kind === 'choose' ? chooseButtonRef.current : resultRef.current;
    target?.focus({ preventScroll: true });
  }, [state]);

  const runCheck = useCallback(
    async (file: File) => {
      const id = (requestIdRef.current += 1);
      setCheckingName(file.name);
      setError('');
      try {
        const { prepareScheme: prepare, schemeId: shown } = targetRef.current;
        const target = prepare ? await prepare(file) : shown;
        if (!mountedRef.current || requestIdRef.current !== id) return;
        const result = await checkCodebook(projectId, file, target);
        if (!mountedRef.current || requestIdRef.current !== id) return;
        setUseFileKeys(new Set());
        if (result.problems.length > 0) {
          setState({ kind: 'problems', file, check: result });
        } else {
          setState({ kind: 'check', file, check: result, recheckedNotice: false, schemeId: target });
        }
      } catch (err) {
        if (!mountedRef.current || requestIdRef.current !== id) return;
        if (isFileReadError(err)) {
          setState({ kind: 'choose' });
          setError('the file changed after it was chosen. choose it again.');
        } else {
          setError(errorText(err, 'could not check the codebook.'));
        }
      } finally {
        if (mountedRef.current && requestIdRef.current === id) {
          setCheckingName(null);
        }
      }
    },
    [projectId],
  );

  const handleFileList = useCallback(
    (files: FileList | null | undefined) => {
      // A file dropped while another is being imported must not take the place of what comes back.
      if (!files || files.length === 0 || importingRef.current) return;
      if (files.length > 1) {
        setError('choose one csv file at a time.');
        return;
      }
      const file = files[0];
      if (!file) return;
      void runCheck(file);
    },
    [runCheck],
  );

  // Dropping a file anywhere works while this view is open, also beside the dialog: the browser would open the
  // file there, in place of the app.
  useEffect(() => {
    const dialog = dialogRef.current?.parentElement;
    if (!dialog) return;

    function onDragEnter(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDragging(true);
    }

    function onDragOver(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    }

    function onDragLeave(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragging(false);
    }

    function onDrop(event: DragEvent) {
      if (!event.dataTransfer?.files?.length) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragging(false);
      handleFileList(event.dataTransfer.files);
    }

    dialog.addEventListener('dragenter', onDragEnter);
    dialog.addEventListener('dragover', onDragOver);
    dialog.addEventListener('dragleave', onDragLeave);
    dialog.addEventListener('drop', onDrop);
    return () => {
      dragDepthRef.current = 0;
      setDragging(false);
      dialog.removeEventListener('dragenter', onDragEnter);
      dialog.removeEventListener('dragover', onDragOver);
      dialog.removeEventListener('dragleave', onDragLeave);
      dialog.removeEventListener('drop', onDrop);
    };
  }, [dialogRef, handleFileList]);

  async function handleDownloadTemplate() {
    if (downloadingTemplate) return;
    setDownloadingTemplate(true);
    setError('');
    try {
      await downloadCodebookTemplate();
    } catch (err) {
      if (mountedRef.current) setError(errorText(err, 'could not download the template.'));
    } finally {
      if (mountedRef.current) setDownloadingTemplate(false);
    }
  }

  function openFilePicker() {
    if (checkingName || importing) return;
    fileInputRef.current?.click();
  }

  function setChoice(key: string, useFile: boolean) {
    setUseFileKeys((current) => {
      const next = new Set(current);
      if (useFile) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function handleImport() {
    if (state.kind !== 'check' || importing || checkingName) return;
    const { file, check, schemeId: target } = state;
    if (!wouldImportChange(check, useFileKeys)) return;
    const id = (requestIdRef.current += 1);
    const chosen = choosableDifferences(check)
      .filter((diff) => useFileKeys.has(diff.key))
      .map((diff) => diff.key);
    importingRef.current = true;
    setImporting(true);
    onImportingChange?.(true);
    setError('');
    try {
      const updated = await importCodebook(projectId, file, { seen: check.seen, useFile: chosen }, target);
      // Also when this view was left meanwhile: the import was saved, so the scheme has to show it.
      await onImported(updated, formatImportedStatus(file.name, check, new Set(chosen)));
      if (mountedRef.current) onLeave();
    } catch (err) {
      if (!mountedRef.current || requestIdRef.current !== id) return;
      if (isFileReadError(err)) {
        setState({ kind: 'choose' });
        setError('the file changed after it was chosen. choose it again.');
        return;
      }
      if (err instanceof ApiError && err.status === 409) {
        onSchemeRefusal(projectId, target);
        // Re-check with the same file and preserve choices whose keys still apply.
        try {
          const fresh = await checkCodebook(projectId, file, target);
          if (!mountedRef.current || requestIdRef.current !== id) return;
          if (fresh.problems.length > 0) {
            setUseFileKeys(new Set());
            setState({ kind: 'problems', file, check: fresh });
          } else {
            setUseFileKeys((current) => reconcileChoices(fresh, current));
            setState({ kind: 'check', file, check: fresh, recheckedNotice: true, schemeId: target });
          }
        } catch (recheckErr) {
          if (!mountedRef.current || requestIdRef.current !== id) return;
          if (isFileReadError(recheckErr)) {
            setState({ kind: 'choose' });
            setError('the file changed after it was chosen. choose it again.');
          } else {
            setError(errorText(recheckErr, 'could not re-check the codebook.'));
          }
        }
        return;
      }
      setError(errorText(err, 'could not import the codebook.'));
    } finally {
      importingRef.current = false;
      onImportingChange?.(false);
      if (mountedRef.current) setImporting(false);
    }
  }

  const busy = Boolean(checkingName) || importing;

  const chooseBlock = (
    <div className="codebook-choose">
      <button
        className={`import-dropzone codebook-dropzone ${dragging ? 'dragging' : ''} ${busy ? 'disabled' : ''}`}
        disabled={busy}
        onClick={openFilePicker}
        ref={chooseButtonRef}
        type="button"
      >
        <span>{checkingName ? `checking ${checkingName}…` : 'drop a csv codebook here, or click to choose one'}</span>
        <span className="import-dropzone-note">
          a csv file with one row per tag, exported from stepthrough or edited in a spreadsheet.
          {prepareScheme ? ' the new scheme is named after it.' : ''}
        </span>
      </button>
      <div className="codebook-choose-actions">
        <button
          className="analysis-task-link subtle"
          disabled={downloadingTemplate}
          onClick={() => void handleDownloadTemplate()}
          type="button"
        >
          {downloadingTemplate ? 'downloading template…' : 'download a template'}
        </button>
      </div>
    </div>
  );

  const fileInput = (
    <input
      accept=".csv,.tsv,.txt,text/csv"
      aria-hidden="true"
      className="codebook-file-input"
      onChange={(event) => {
        handleFileList(event.target.files);
        event.target.value = '';
      }}
      ref={fileInputRef}
      tabIndex={-1}
      type="file"
    />
  );

  if (state.kind === 'choose') {
    return (
      <>
        {fileInput}
        <div className="coding-scheme-body codebook-import-body">
          {chooseBlock}
          {error ? (
            <p className="editable-name-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="confirm-dialog-actions codebook-import-footer">
          <button className="analysis-task-link subtle" onClick={onLeave} type="button">
            cancel
          </button>
        </div>
      </>
    );
  }

  if (state.kind === 'problems') {
    return (
      <>
        {fileInput}
        <div className="coding-scheme-body codebook-import-body">
          <div className="codebook-problems" role="alert">
            <p className="codebook-problems-lead" ref={resultRef} tabIndex={-1}>
              nothing was imported. fix these in the file and choose it again:
            </p>
            <ul className="codebook-problems-list">
              {state.check.problems.map((problem, index) => (
                <li key={`${problem.row ?? 'file'}-${index}`}>{formatProblem(problem)}</li>
              ))}
            </ul>
          </div>
          {chooseBlock}
          {error ? (
            <p className="editable-name-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="confirm-dialog-actions codebook-import-footer">
          <button className="analysis-task-link subtle" onClick={onLeave} type="button">
            cancel
          </button>
        </div>
      </>
    );
  }

  const { file, check, recheckedNotice } = state;
  const choosable = choosableDifferences(check);
  const canImport = wouldImportChange(check, useFileKeys);
  const alreadyHasEverything = noChangesMessage(check);
  const hasAdditions = check.new_dimensions.length > 0 || check.new_tags.length > 0;

  return (
    <>
      {fileInput}
      <div className="coding-scheme-body codebook-import-body">
        <div className="codebook-check-head">
          <p className="codebook-check-summary" ref={resultRef} tabIndex={-1}>
            {checkSummaryLine(file.name, check)}
          </p>
          <button
            className="analysis-task-link subtle"
            disabled={busy}
            onClick={openFilePicker}
            type="button"
          >
            {checkingName ? `checking ${checkingName}…` : 'choose another file'}
          </button>
        </div>

        {recheckedNotice ? (
          <p className="codebook-note is-warning" role="status">
            the coding scheme changed meanwhile, so this is a new check. nothing was imported yet.
          </p>
        ) : null}

        {check.guessed_encoding ? (
          <p className="codebook-note">
            the file is not saved as utf-8, so check that accents look right.
          </p>
        ) : null}

        {check.ignored_columns.length > 0 ? (
          <p className="codebook-note">
            columns not used: {check.ignored_columns.join(', ')}
          </p>
        ) : null}

        {alreadyHasEverything ? (
          <p className="codebook-empty-note">{alreadyHasEverything}</p>
        ) : null}

        {hasAdditions ? (
          <section className="codebook-section">
            <h3 className="codebook-section-title">will be added</h3>
            <ul className="codebook-list">
              {check.new_dimensions.map((dim) => (
                <li className="codebook-item" key={`new-dim:${dim.name}`}>
                  <div className="codebook-item-head">
                    <span className="codebook-item-name">{dim.name}</span>
                    <span className="codebook-item-meta">{describeNewDimension(dim)}</span>
                  </div>
                  {dim.tags.length > 0 ? (
                    <p className="codebook-item-detail">{dim.tags.join(', ')}</p>
                  ) : null}
                </li>
              ))}
              {check.new_tags.map((entry) => (
                <li className="codebook-item" key={`new-tags:${entry.dimension}`}>
                  <div className="codebook-item-head">
                    <span className="codebook-item-name">{entry.dimension}</span>
                    <span className="codebook-item-meta">{describeNewTags(entry)}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {check.filled.length > 0 ? (
          <section className="codebook-section">
            <h3 className="codebook-section-title">will be filled in</h3>
            <ul className="codebook-list">
              {check.filled.map((item, index) => (
                <li className="codebook-item" key={`filled:${item.dimension}:${item.tag ?? ''}:${item.field}:${index}`}>
                  <span className="codebook-item-line">{describeFilled(item)}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {check.differences.length > 0 ? (
          <section className="codebook-section">
            <div className="codebook-section-head">
              <h3 className="codebook-section-title">differs from this coding scheme</h3>
              {choosable.length >= 3 ? (
                <div className="codebook-bulk-choices">
                  <button
                    className="analysis-task-link subtle"
                    disabled={busy}
                    onClick={() => setUseFileKeys(new Set())}
                    type="button"
                  >
                    keep all
                  </button>
                  <button
                    className="analysis-task-link subtle"
                    disabled={busy}
                    onClick={() => setUseFileKeys(new Set(choosable.map((diff) => diff.key)))}
                    type="button"
                  >
                    use the file's for all
                  </button>
                </div>
              ) : null}
            </div>
            <div className="codebook-diffs">
              {check.differences.map((diff) => {
                const blocked = diff.blocked_by_steps > 0;
                const useFile = useFileKeys.has(diff.key);
                const currentText = formatDifferenceValue(diff, 'current');
                const fileText = formatDifferenceValue(diff, 'from_file');
                const radioName = `codebook-diff-${diff.key}`;
                if (blocked) {
                  return (
                    <div className="codebook-diff" key={diff.key}>
                      <p className="codebook-diff-legend">{describeDifferenceLabel(diff)}</p>
                      <p className="codebook-diff-blocked">{blockedDifferenceText(diff)}</p>
                    </div>
                  );
                }
                return (
                  <fieldset className="codebook-diff" key={diff.key}>
                    <legend className="codebook-diff-legend">{describeDifferenceLabel(diff)}</legend>
                    <label className={`codebook-choice ${!useFile ? 'is-selected' : ''}`}>
                      <input
                        checked={!useFile}
                        disabled={busy}
                        name={radioName}
                        onChange={() => setChoice(diff.key, false)}
                        type="radio"
                      />
                      <span className="codebook-choice-text">
                        <span className="codebook-choice-tag">keep:</span> {currentText}
                      </span>
                    </label>
                    <label className={`codebook-choice ${useFile ? 'is-selected' : ''}`}>
                      <input
                        checked={useFile}
                        disabled={busy}
                        name={radioName}
                        onChange={() => setChoice(diff.key, true)}
                        type="radio"
                      />
                      <span className="codebook-choice-text">
                        <span className="codebook-choice-tag">use the file's:</span> {fileText}
                      </span>
                    </label>
                  </fieldset>
                );
              })}
            </div>
          </section>
        ) : null}

        {check.missing.length > 0 ? (
          <section className="codebook-section">
            <h3 className="codebook-section-title">not in the file, stays</h3>
            {renamedHint(check.missing) ? <p className="codebook-item-hint">{renamedHint(check.missing)}</p> : null}
            <ul className="codebook-list">
              {check.missing.map((item) => {
                const info = describeMissing(item);
                return (
                  <li className="codebook-item" key={`missing:${item.dimension}:${item.tag ?? ''}`}>
                    <div className="codebook-item-head">
                      <span className="codebook-item-name">{info.name}</span>
                      {info.usage ? <span className="codebook-item-meta">{info.usage}</span> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {error ? (
          <p className="editable-name-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <div className="confirm-dialog-actions codebook-import-footer">
        <button className="analysis-task-link subtle" disabled={importing} onClick={onLeave} type="button">
          cancel
        </button>
        <button
          className="analysis-pill success"
          disabled={!canImport || busy}
          onClick={() => void handleImport()}
          type="button"
        >
          {importing ? 'importing…' : 'import'}
        </button>
      </div>
    </>
  );
}
