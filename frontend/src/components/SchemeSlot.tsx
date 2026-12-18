import { useIsFetching } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

import { lowerOutsideQuotes } from '../lib/formatters';
import { isCommandBarInput } from '../lib/utils';
import type { CodingSchemeSummary, SchemeSwitchPreview } from '../types';
import { useCoding } from './CodingProvider';
import { useConfirm } from './ConfirmDialog';
import { SchemeReel } from './SchemeReel';
import { SchemeStripe } from './SchemeStripe';

/** The width of a stripe in the switch menu: the menu's width less its padding. */
const MENU_STRIPE_WIDTH = 248;
/** How long the tags of the old scheme may stay faded while the run reloads, before they show again regardless. */
const EJECT_LIMIT_MS = 5000;
/** The longest wait before a tag slots in, for the one farthest from the top left of the steps. */
const WAVE_SPREAD_MS = 420;
/** How long the pointer rests on a scheme in the menu before the reel turns to it: passing over one on the way to
 *  another turns nothing. */
const POINT_DELAY_MS = 90;

export interface SchemeSlotProps {
  runId: string;
}

interface PendingSwitch {
  scheme: CodingSchemeSummary;
  preview: SchemeSwitchPreview | null;
  previewError: string | null;
  bringOver: boolean;
  /** Whether the person has touched the tick box: then the preview's default no longer applies. */
  chosen: boolean;
}

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function dimensionsLabel(count: number): string {
  if (count === 0) return 'no dimensions yet';
  return count === 1 ? '1 dimension' : `${count} dimensions`;
}

function stepsLabel(count: number): string {
  return count === 1 ? '1 step' : `${count} steps`;
}

function tagsLabel(count: number): string {
  return count === 1 ? '1 tag' : `${count} tags`;
}

/**
 * Lets the tags on the run's steps fade out while a switch is on its way, and slot in again, in a wave from the top
 * left, once the run has come back with the new scheme. Works on the tags wherever the steps are shown (grid, list,
 * gallery), through an attribute on the page, so the step views need no part in it.
 */
function useSchemeMotion(runId: string, schemeId: string | null) {
  const fetchingRun = useIsFetching({ queryKey: ['run', runId] }) > 0;
  // the scheme on its way out, while the switch is on its way
  const [ejecting, setEjecting] = useState<string | null>(null);
  // once a switch has been made here, the name of every scheme that comes in slides in (the one shown with the page sits)
  const [switched, setSwitched] = useState(false);
  const lastSchemeRef = useRef(schemeId);
  const waitingRef = useRef(false);

  const setPhase = useCallback((phase: 'out' | 'in' | null) => {
    const root = document.documentElement;
    if (phase) root.dataset.schemeMotion = phase;
    else delete root.dataset.schemeMotion;
  }, []);

  const eject = useCallback(() => {
    setSwitched(true);
    if (prefersReducedMotion()) return;
    waitingRef.current = true;
    setEjecting(schemeId);
    setPhase('out');
  }, [schemeId, setPhase]);

  const cancel = useCallback(() => {
    waitingRef.current = false;
    setEjecting(null);
    setPhase(null);
  }, [setPhase]);

  // Another run starts seated again.
  useEffect(() => {
    setSwitched(false);
    setEjecting(null);
  }, [runId]);

  // Never leave the old tags faded for long, also when the answer never comes.
  useEffect(() => {
    if (!ejecting) return;
    const timer = window.setTimeout(cancel, EJECT_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [cancel, ejecting]);

  // Once the run shows the new scheme and has stopped loading, its tags slot in.
  useLayoutEffect(() => {
    const changed = schemeId !== lastSchemeRef.current;
    if (changed && !fetchingRun) lastSchemeRef.current = schemeId;
    if (!changed || fetchingRun || !waitingRef.current) return;
    waitingRef.current = false;
    setEjecting(null);
    const chips = Array.from(document.querySelectorAll<HTMLElement>('.step-tag-chip'));
    const top = Math.min(...chips.map((chip) => chip.getBoundingClientRect().top), window.innerHeight);
    const left = Math.min(...chips.map((chip) => chip.getBoundingClientRect().left), window.innerWidth);
    for (const chip of chips) {
      const box = chip.getBoundingClientRect();
      const reach = (box.left - left) / window.innerWidth + (box.top - top) / window.innerHeight;
      chip.style.setProperty('--scheme-wave', `${Math.round(Math.min(reach, 1) * WAVE_SPREAD_MS)}ms`);
    }
    setPhase('in');
    const timer = window.setTimeout(() => {
      setPhase(null);
      for (const chip of chips) chip.style.removeProperty('--scheme-wave');
    }, WAVE_SPREAD_MS + 500);
    return () => window.clearTimeout(timer);
  }, [fetchingRun, schemeId, setPhase]);

  useEffect(() => () => setPhase(null), [setPhase]);

  return { ejecting, switched, eject, cancel };
}

/**
 * The run's coding scheme on the run page. With one scheme in the project it is the plain button that opens the
 * editor, as before. With more, the run's scheme shows in a slot beside its name, an opening onto a reel that carries
 * every scheme of the project (SchemeReel), and the menu lists the others to switch to. Pointing at one there turns
 * the reel to it, as a preview, and back again on leaving. Switching asks one question first (the tags stay with the
 * old scheme, out of sight), and can bring over the tags whose names match; on the answer the reel stays on the new
 * scheme. Tags the run keeps in schemes it no longer uses show as a small sign on
 * the slot, and can be deleted from the menu.
 */
export function SchemeSlot({ runId }: SchemeSlotProps) {
  const coding = useCoding();
  const { schemes, activeSchemeId, scheme, hiddenTags } = coding;
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<PendingSwitch | null>(null);
  const [switching, setSwitching] = useState(false);
  const [clearing, setClearing] = useState<string | null>(null);
  const [error, setError] = useState('');
  const shellRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const previewRequestRef = useRef(0);
  const { confirm, dialog } = useConfirm();
  const { switched, eject, cancel } = useSchemeMotion(runId, activeSchemeId);
  // the scheme the reel turns to as soon as a switch is answered, before the run comes back with it
  const [turningTo, setTurningTo] = useState<string | null>(null);
  // the scheme pointed at or focused in the menu, which the reel turns to as a preview
  const [pointedId, setPointedId] = useState<string | null>(null);
  const pointTimerRef = useRef<number | undefined>(undefined);
  const point = useCallback((schemeId: string | null) => {
    window.clearTimeout(pointTimerRef.current);
    pointTimerRef.current = window.setTimeout(() => setPointedId(schemeId), POINT_DELAY_MS);
  }, []);
  const shownId = turningTo ?? activeSchemeId;
  const titleId = useId();
  const nameMotion = switched ? ' is-arriving' : '';

  const current = schemes.find((item) => item.id === activeSchemeId) ?? null;
  const currentName = current?.name ?? scheme.name ?? 'coding scheme';
  const shownName = schemes.find((item) => item.id === shownId)?.name ?? currentName;
  // The reel turns to the scheme of a switch on its way; else, while the menu is open, to the scheme pointed at, or
  // the one asked about; else it shows the run's own.
  const reelId = turningTo ?? (open ? (pointedId ?? pending?.scheme.id ?? null) : null) ?? activeSchemeId;

  // The preview ends with the menu.
  useEffect(() => {
    if (open) return;
    window.clearTimeout(pointTimerRef.current);
    setPointedId(null);
  }, [open]);
  useEffect(() => () => window.clearTimeout(pointTimerRef.current), []);
  const hiddenSteps = hiddenTags.reduce((sum, item) => sum + item.step_count, 0);
  const hiddenOf = useCallback(
    (schemeId: string) => hiddenTags.find((item) => item.scheme_id === schemeId) ?? null,
    [hiddenTags],
  );

  const close = useCallback((returnFocus = true) => {
    setOpen(false);
    setPending(null);
    setError('');
    previewRequestRef.current += 1;
    if (returnFocus) window.requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  // A new run, or a run whose scheme changed elsewhere, starts with the menu closed.
  useEffect(() => {
    setOpen(false);
    setPending(null);
    setError('');
    setTurningTo(null);
  }, [runId]);

  // Once the run has come back with the scheme the reel turned to, the run's own scheme takes over.
  useEffect(() => {
    if (turningTo !== null && turningTo === activeSchemeId) setTurningTo(null);
  }, [activeSchemeId, turningTo]);

  // Escape closes, a click elsewhere too.
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || isCommandBarInput(event.target)) return;
      // The question before deleting hidden tags answers Escape itself.
      if (document.querySelector('.confirm-overlay')) return;
      event.preventDefault();
      event.stopPropagation();
      if (pending && !switching) setPending(null);
      else close();
    }
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (target && shellRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.confirm-overlay')) return;
      close(false);
    }
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [close, open, pending, switching]);

  // On opening, the focus goes to the run's own scheme in the list.
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      popoverRef.current?.querySelector<HTMLElement>('.scheme-switch-option.is-current')?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const choose = useCallback(
    (target: CodingSchemeSummary) => {
      setError('');
      if (target.id === activeSchemeId) {
        setPending(null);
        return;
      }
      const request = (previewRequestRef.current += 1);
      setPending({ scheme: target, preview: null, previewError: null, bringOver: false, chosen: false });
      coding.previewSwitch(target.id).then(
        (preview) => {
          if (previewRequestRef.current !== request) return;
          setPending((now) =>
            now && now.scheme.id === target.id
              ? { ...now, preview, bringOver: now.chosen ? now.bringOver : preview.same_names && preview.steps > 0 }
              : now,
          );
        },
        (problem: unknown) => {
          if (previewRequestRef.current !== request) return;
          const message = problem instanceof Error ? lowerOutsideQuotes(problem.message) : 'could not count the tags';
          setPending((now) => (now && now.scheme.id === target.id ? { ...now, previewError: message } : now));
        },
      );
    },
    [activeSchemeId, coding],
  );

  async function confirmSwitch() {
    if (!pending || switching) return;
    setSwitching(true);
    setError('');
    eject();
    setTurningTo(pending.scheme.id);
    try {
      await coding.switchRunScheme(pending.scheme.id, pending.bringOver);
      close();
    } catch (problem) {
      cancel();
      setTurningTo(null);
      setError(problem instanceof Error ? lowerOutsideQuotes(problem.message) : 'could not switch the coding scheme.');
    } finally {
      setSwitching(false);
    }
  }

  async function deleteHidden(schemeId: string, schemeName: string, steps: number) {
    const ok = await confirm({
      message: `delete the tags this run keeps in ‘${schemeName}’?`,
      detail: `${stepsLabel(steps)} of this run have tags in ‘${schemeName}’, which this run no longer uses. Deleting them cannot be undone; the scheme itself and the other runs stay as they are.`,
      confirmLabel: 'delete',
      danger: true,
    });
    if (!ok) return;
    setClearing(schemeId);
    setError('');
    try {
      await coding.clearHiddenTags(schemeId);
    } catch (problem) {
      setError(problem instanceof Error ? lowerOutsideQuotes(problem.message) : 'could not delete the tags.');
    } finally {
      setClearing(null);
    }
  }

  function handleListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const options = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('.scheme-switch-option'));
    const index = options.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    event.preventDefault();
    const next = options[(index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length];
    next?.focus();
  }

  // One scheme or none: the button that opens the editor, as before.
  if (schemes.length < 2) {
    return (
      <>
        <button
          className="analysis-task-link subtle coding-scheme-toolbar-btn"
          onClick={() => void coding.openSchemeDialog()}
          title="edit the project's coding scheme"
          type="button"
        >
          coding scheme
        </button>
        {dialog}
      </>
    );
  }

  const keptElsewhere = hiddenTags.length
    ? `${stepsLabel(hiddenSteps)} also keep tags in ${hiddenTags.map((item) => `‘${item.scheme_name}’`).join(' and ')}, out of sight`
    : '';
  const slotTitle = keptElsewhere
    ? `${currentName}, the coding scheme of this run. ${keptElsewhere}.`
    : `${currentName}, the coding scheme of this run`;

  return (
    <div className={`scheme-slot-shell${open ? ' is-open' : ''}`} ref={shellRef}>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className="analysis-task-link subtle coding-scheme-toolbar-btn scheme-slot-trigger"
        onClick={() => (open ? close() : setOpen(true))}
        ref={triggerRef}
        title={slotTitle}
        type="button"
      >
        <span className="scheme-slot-holder">
          <SchemeReel key={runId} schemeId={reelId} schemes={schemes} />
          {/* Tags kept in another scheme: the app's small sign for "something more here", as on the export button;
              the tooltip and the menu say what. */}
          {keptElsewhere ? (
            <>
              <span className="sr-only">, {keptElsewhere}</span>
              <span aria-hidden="true" className="export-left-out-sign scheme-slot-kept-sign" />
            </>
          ) : null}
        </span>
        <span className={`scheme-slot-name${nameMotion}`} key={`name-${shownId ?? 'none'}`}>
          {shownName}
        </span>
        <span aria-hidden="true" className="scheme-slot-caret" />
      </button>

      {open ? (
        <div aria-labelledby={titleId} className="candidate-export-popover scheme-switch-popover" ref={popoverRef} role="dialog">
          <div className="export-menu-body scheme-switch-body">
            <span className="export-menu-section-title" id={titleId}>
              coding scheme of this run
            </span>
            <div aria-label="coding schemes" className="scheme-switch-list" onKeyDown={handleListKeyDown} role="group">
              {schemes.map((item) => {
                const isCurrent = item.id === activeSchemeId;
                const isPending = pending?.scheme.id === item.id;
                const kept = hiddenOf(item.id);
                return (
                  <div
                    className={`scheme-switch-item${isPending ? ' is-pending' : ''}`}
                    key={item.id}
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) point(null);
                    }}
                    onFocus={() => point(item.id)}
                    onPointerEnter={() => point(item.id)}
                    onPointerLeave={() => point(null)}
                  >
                    <button
                      aria-current={isCurrent ? 'true' : undefined}
                      aria-expanded={isCurrent ? undefined : isPending}
                      className={`scheme-switch-option${isCurrent ? ' is-current' : ''}${isPending ? ' is-pending' : ''}`}
                      disabled={switching}
                      onClick={() => (isPending ? setPending(null) : choose(item))}
                      type="button"
                    >
                      <span className="scheme-switch-stripe">
                        <SchemeStripe height={6} names={item.dimension_names} tagCounts={item.tag_counts} width={MENU_STRIPE_WIDTH} />
                      </span>
                      <span className="scheme-switch-copy">
                        <span className="export-menu-part-label scheme-switch-name">{item.name}</span>
                        <span className="export-menu-part-desc">
                          {dimensionsLabel(item.dimension_count)}
                          {kept ? `, tags on ${stepsLabel(kept.step_count)} of this run` : ''}
                        </span>
                      </span>
                      {isCurrent ? <span className="scheme-switch-mark">in use</span> : null}
                    </button>
                    {isPending && pending ? (
                      <div className="scheme-switch-question">
                        <p className="scheme-switch-copy-text">
                          {kept
                            ? `the tags this run has in ‘${currentName}’ stay with it, out of sight, and those it kept in ‘${item.name}’ come back.`
                            : `the tags this run has in ‘${currentName}’ stay with it, out of sight, and come back if you switch back.`}
                        </p>
                        <label
                          className={`export-menu-part${
                            pending.preview && pending.preview.steps === 0 ? ' is-disabled' : ''
                          }`}
                        >
                          <input
                            checked={pending.bringOver && Boolean(pending.preview?.steps)}
                            disabled={!pending.preview || pending.preview.steps === 0 || switching}
                            onChange={(event) =>
                              setPending((now) => (now ? { ...now, bringOver: event.target.checked, chosen: true } : now))
                            }
                            type="checkbox"
                          />
                          <span className="export-menu-part-copy">
                            <span className="export-menu-part-label">bring over tags with the same names</span>
                            <span className="export-menu-part-desc">
                              {pending.previewError
                                ? pending.previewError
                                : !pending.preview
                                  ? 'counting…'
                                  : pending.preview.steps > 0
                                    ? `${tagsLabel(pending.preview.tags)} on ${stepsLabel(pending.preview.steps)}, where the dimension and the tag are named alike`
                                    : kept
                                      ? `none to add to the tags the steps kept in ‘${item.name}’`
                                      : pending.preview.same_names
                                        ? `this run has no tags in ‘${currentName}’ to bring over`
                                        : `no dimension and tag in ‘${item.name}’ has the name of one this run uses`}
                            </span>
                          </span>
                        </label>
                        {/* as in the app's other questions: on the right, cancel before the button that goes ahead */}
                        <div className="scheme-switch-actions">
                          <button
                            className="analysis-task-link subtle"
                            disabled={switching}
                            onClick={() => setPending(null)}
                            type="button"
                          >
                            cancel
                          </button>
                          <button
                            className="analysis-pill success scheme-switch-submit"
                            disabled={switching}
                            onClick={() => void confirmSwitch()}
                            type="button"
                          >
                            {switching ? 'switching…' : 'switch'}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {hiddenTags.length ? (
              <div className="export-menu-notes scheme-switch-hidden">
                {hiddenTags.map((item) => (
                  <button
                    className="analysis-task-link subtle scheme-switch-clear"
                    disabled={clearing !== null || switching}
                    key={item.scheme_id}
                    onClick={() => void deleteHidden(item.scheme_id, item.scheme_name, item.step_count)}
                    title={`${stepsLabel(item.step_count)} of this run keep tags in ‘${item.scheme_name}’, out of sight`}
                    type="button"
                  >
                    {clearing === item.scheme_id ? 'deleting…' : `delete the tags kept in ‘${item.scheme_name}’…`}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="export-menu-footer scheme-switch-footer">
            {error ? (
              <p className="export-menu-error" role="alert">
                {error}
              </p>
            ) : null}
            <button
              className="analysis-task-link subtle scheme-switch-edit"
              onClick={() => {
                close(false);
                void coding.openSchemeDialog({ schemeId: activeSchemeId });
              }}
              type="button"
            >
              edit coding schemes…
            </button>
          </div>
        </div>
      ) : null}
      {dialog}
    </div>
  );
}
