import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, joinProject, lookAtInvite } from '../../api';
import { EntryBackdrop } from '../../components/EntryBackdrop';
import { PairingCode } from '../../components/PairingCode';
import { lowerOutsideQuotes } from '../../lib/formatters';
import { parsePairingCode } from '../../lib/sharing';
import type { InviteDetails, Project } from '../../types';

export interface JoinProjectScreenProps {
  /** Raw code from `#join=` or `/join <code>`; null opens straight on the entry cells. */
  initialRawCode?: string | null;
  /** Shown on Stepthrough without logins when a `#join=` link is opened. */
  noLogins?: boolean;
  /** Shown when this account cannot join shared projects (shared or visitor account). */
  blockedReason?: string | null;
  /** Escape belongs to a window in the corner (settings, account, a guide) while one is open. */
  windowOpen?: boolean;
  onJoined: (project: Project, savedDisplayName: boolean) => void;
  onCancel: () => void;
}

type JoinStep =
  | { kind: 'checking-link'; message: string }
  | { kind: 'entry'; checking: boolean; error: string | null; errorNonce: number }
  | { kind: 'confirm'; code: string; details: InviteDetails; joining: boolean; error: string | null };

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? lowerOutsideQuotes(error.message) : fallback;
}

/**
 * Full-page pairing screen for joining a shared project.
 * Step 1: enter an 8-character pairing code (skipped when opened from a `#join=` link).
 * Step 2: see the project name and inviter, optionally set a display name, and join.
 */
export function JoinProjectScreen({
  initialRawCode = null,
  noLogins = false,
  blockedReason = null,
  windowOpen = false,
  onJoined,
  onCancel,
}: JoinProjectScreenProps) {
  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const joinButtonRef = useRef<HTMLButtonElement | null>(null);
  const onJoinedRef = useRef(onJoined);
  onJoinedRef.current = onJoined;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const [displayName, setDisplayName] = useState('');
  const [step, setStep] = useState<JoinStep>(() => {
    if (noLogins || blockedReason) {
      return { kind: 'entry', checking: false, error: null, errorNonce: 0 };
    }
    if (initialRawCode) {
      const parsed = parsePairingCode(initialRawCode);
      if (parsed) return { kind: 'checking-link', message: 'checking code…' };
      return { kind: 'entry', checking: false, error: 'that pairing code is not valid.', errorNonce: 0 };
    }
    return { kind: 'entry', checking: false, error: null, errorNonce: 0 };
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || windowOpen) return;
      event.preventDefault();
      onCancelRef.current();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [windowOpen]);

  const lookupCode = useCallback(async (code: string, fromLink: boolean) => {
    const id = (requestIdRef.current += 1);
    if (fromLink) {
      setStep({ kind: 'checking-link', message: 'checking code…' });
    } else {
      setStep((current) => ({
        kind: 'entry',
        checking: true,
        error: null,
        errorNonce: current.kind === 'entry' ? current.errorNonce : 0,
      }));
    }

    try {
      const details = await lookAtInvite(code);
      if (!mountedRef.current || requestIdRef.current !== id) return;
      if (details.already_member) {
        if (fromLink) {
          setStep({ kind: 'checking-link', message: 'opening project…' });
        }
        const project = await joinProject(code, null);
        if (!mountedRef.current || requestIdRef.current !== id) return;
        onJoinedRef.current(project, false);
        return;
      }
      setDisplayName('');
      setStep({ kind: 'confirm', code, details, joining: false, error: null });
    } catch (error) {
      if (!mountedRef.current || requestIdRef.current !== id) return;
      const message = errorText(error, 'that pairing code did not work.');
      setStep((current) => ({
        kind: 'entry',
        checking: false,
        error: message,
        errorNonce: fromLink ? 0 : (current.kind === 'entry' ? current.errorNonce : 0) + 1,
      }));
    }
  }, []);

  // When opened with a `#join=` link (or a code from `/join`), look it up at once.
  useEffect(() => {
    if (noLogins || blockedReason) return;
    if (!initialRawCode) {
      setStep({ kind: 'entry', checking: false, error: null, errorNonce: 0 });
      return;
    }
    const parsed = parsePairingCode(initialRawCode);
    if (!parsed) {
      setStep({ kind: 'entry', checking: false, error: 'that pairing code is not valid.', errorNonce: 0 });
      return;
    }
    void lookupCode(parsed, true);
  }, [blockedReason, initialRawCode, lookupCode, noLogins]);

  useEffect(() => {
    if (step.kind !== 'confirm' || step.details.needs_display_name) return;
    const frame = window.requestAnimationFrame(() => {
      joinButtonRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [step.kind, step.kind === 'confirm' ? step.details.needs_display_name : false]);

  async function handleJoinSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step.kind !== 'confirm' || step.joining) return;
    const id = (requestIdRef.current += 1);
    const trimmedName = step.details.needs_display_name ? displayName.trim() : '';
    setStep({ ...step, joining: true, error: null });
    try {
      const project = await joinProject(step.code, trimmedName || null);
      if (!mountedRef.current || requestIdRef.current !== id) return;
      onJoinedRef.current(project, Boolean(trimmedName));
    } catch (error) {
      if (!mountedRef.current || requestIdRef.current !== id) return;
      const message = errorText(error, 'could not join this project.');
      // If the invite expired, was stopped or hit a rate limit, return to the code cells with the reason.
      if (error instanceof ApiError && (error.status === 404 || error.status === 410 || error.status === 429)) {
        setStep({ kind: 'entry', checking: false, error: message, errorNonce: 1 });
        return;
      }
      setStep((current) => (current.kind === 'confirm' ? { ...current, joining: false, error: message } : current));
    }
  }

  if (noLogins) {
    return (
      <div className="entry-screen">
        <EntryBackdrop />
        <div className="join-screen">
          <p className="join-screen-heading">joining a shared project only works on a server with logins.</p>
          <button className="analysis-task-link subtle" onClick={onCancel} type="button">
            back to stepthrough
          </button>
        </div>
      </div>
    );
  }

  if (blockedReason) {
    return (
      <div className="entry-screen">
        <EntryBackdrop />
        <div className="join-screen">
          <p className="join-screen-heading">{blockedReason}</p>
          <button className="analysis-task-link subtle" onClick={onCancel} type="button">
            back to stepthrough
          </button>
        </div>
      </div>
    );
  }

  if (step.kind === 'checking-link') {
    return (
      <div className="entry-screen">
        <EntryBackdrop />
        <div className="join-screen">
          <p className="join-screen-heading">{step.message}</p>
          <button className="analysis-task-link subtle" onClick={onCancel} type="button">
            not now
          </button>
        </div>
      </div>
    );
  }

  if (step.kind === 'confirm') {
    return (
      <div className="entry-screen">
        <EntryBackdrop />
        <form className="join-screen join-screen-confirm" onSubmit={(event) => void handleJoinSubmit(event)}>
          <h1 className="join-project-name">{step.details.project_name}</h1>
          {step.details.invited_by ? <p className="join-project-from">from {step.details.invited_by}</p> : null}

          {step.details.needs_display_name ? (
            <div className="join-display-name">
              <input
                aria-label="your name"
                autoFocus
                className="join-display-input"
                disabled={step.joining}
                maxLength={80}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="your name"
                type="text"
                value={displayName}
              />
              <p className="join-display-hint">otherwise they see {step.details.your_name}</p>
            </div>
          ) : null}

          {step.error ? (
            <p className="editable-name-error join-screen-error" role="alert">
              {step.error}
            </p>
          ) : null}

          <div className="join-confirm-actions">
            <button
              className="analysis-pill success share-primary-btn"
              disabled={step.joining}
              ref={joinButtonRef}
              type="submit"
            >
              {step.joining ? 'joining…' : 'join'}
            </button>
            <button
              className="analysis-task-link subtle"
              disabled={step.joining}
              onClick={onCancel}
              type="button"
            >
              not now
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="entry-screen">
      <EntryBackdrop />
      <div className="join-screen">
        <p className="join-screen-heading">enter a pairing code</p>
        <PairingCode
          autoFocus
          disabled={step.checking}
          error={step.error}
          errorNonce={step.errorNonce}
          label="pairing code"
          mode="entry"
          onClearError={() =>
            setStep((current) => (current.kind === 'entry' ? { ...current, error: null } : current))
          }
          onComplete={(code) => void lookupCode(code, false)}
        />
        {step.checking ? <p className="join-screen-status">checking…</p> : null}
        <button className="analysis-task-link subtle" onClick={onCancel} type="button">
          back to stepthrough
        </button>
      </div>
    </div>
  );
}
