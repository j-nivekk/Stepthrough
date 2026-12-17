import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';

import {
  changeOwnName,
  endProjectInvite,
  getProjectSharing,
  makeProjectInvite,
  removeProjectMember,
  setProjectMemberRole,
} from '../../api';
import { FloatingActionMenu, type ActionItem } from '../../components/ActionMenu';
import { useConfirm, type ConfirmRequest } from '../../components/ConfirmDialog';
import { triggerMenuAnchor, type ContextMenuState } from '../../components/ContextMenu';
import { EditableName } from '../../components/EditableName';
import { PairingCode } from '../../components/PairingCode';
import { lowerOutsideQuotes } from '../../lib/formatters';
import {
  DEFAULT_INVITE_EXPIRY_HOURS,
  formatExpiryChoice,
  formatInviteExpiry,
  inviteExpiryChoice,
  inviteExpiryOptions,
  joinLinkAddress,
  leaveProjectStatus,
  memberDisplayName,
  memberRowActions,
} from '../../lib/sharing';
import { isCommandBarInput } from '../../lib/utils';
import type { ProjectMember, ProjectSharing, SessionUser } from '../../types';

export interface ShareDialogProps {
  projectId: string;
  projectName: string;
  user: SessionUser;
  onClose: () => void;
  /** After choosing a display name here. */
  onRenamed: () => void;
  /** Called once the logged-in account has left this project: closes the window and shows the project list. */
  onLeftProject: (projectId: string) => void;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? lowerOutsideQuotes(error.message) : fallback;
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function selectElementContents(element: HTMLElement | null): void {
  if (!element || typeof window === 'undefined') return;
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * Small centred modal for sharing a project via a pairing code, managing members and leaving a project.
 * Focus trap, Escape and backdrop handling mirror CodingSchemeDialog.
 */
export function ShareDialog({ projectId, projectName, user, onClose, onLeftProject, onRenamed }: ShareDialogProps) {
  const titleId = useId();
  const queryClient = useQueryClient();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const codeRef = useRef<HTMLDivElement | null>(null);
  const startButtonRef = useRef<HTMLButtonElement | null>(null);
  const fallbackLinkRef = useRef<HTMLInputElement | null>(null);
  const confirmingRef = useRef(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const { confirm, dialog: confirmDialog } = useConfirm();

  const [expiryHours, setExpiryHours] = useState(DEFAULT_INVITE_EXPIRY_HOURS);
  const [expiryMenu, setExpiryMenu] = useState<ContextMenuState | null>(null);
  const [memberMenu, setMemberMenu] = useState<ContextMenuState | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [copiedTarget, setCopiedTarget] = useState<'code' | 'link' | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState('');
  const [showFallbackLink, setShowFallbackLink] = useState(false);
  // Without a display name, whoever has the code sees the name to log in with, perhaps an email address. Once the
  // line about it is there, it stays until the window closes, to show the name chosen.
  const [nameNeeded] = useState(!user.display_name);

  const sharingQuery = useQuery<ProjectSharing>({
    queryKey: ['project-sharing', projectId],
    queryFn: () => getProjectSharing(projectId),
    staleTime: 0,
    retry: false,
  });
  const sharing = sharingQuery.data ?? null;
  const inviteCode = sharing?.invite?.code ?? null;
  const expiryOptions = inviteExpiryOptions(user.delete_after);
  const expiryChoice = inviteExpiryChoice(expiryOptions, expiryHours);

  useEffect(() => {
    setCopiedTarget(null);
    setShowFallbackLink(false);
  }, [inviteCode]);

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  useEffect(() => {
    if (!showFallbackLink) return;
    const frame = window.requestAnimationFrame(() => {
      fallbackLinkRef.current?.focus();
      fallbackLinkRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [showFallbackLink]);

  async function askConfirm(request: ConfirmRequest): Promise<boolean> {
    confirmingRef.current = true;
    try {
      return await confirm(request);
    } finally {
      confirmingRef.current = false;
    }
  }

  const menuOpenRef = useRef(false);
  menuOpenRef.current = Boolean(expiryMenu || memberMenu);

  const handleModalKeyDown = useCallback(
    (event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'defaultPrevented' | 'preventDefault' | 'stopPropagation' | 'target'>) => {
      if (confirmingRef.current || menuOpenRef.current || isCommandBarInput(event.target)) return;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'Tab') {
        const container = dialogRef.current;
        if (!container) return;
        const stops = [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
          (element) => element.getClientRects().length > 0,
        );
        if (!stops.length) return;
        event.preventDefault();
        const here = stops.indexOf(document.activeElement as HTMLElement);
        const next =
          here < 0
            ? event.shiftKey
              ? stops.length - 1
              : 0
            : (here + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
        stops[next]?.focus();
      }
    },
    [onClose],
  );

  // Move focus into the modal on open and restore it when the window closes.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    return () => {
      previous?.focus?.();
    };
  }, []);

  // Fallback for when focus lands on document.body (e.g. after a button becomes disabled).
  useEffect(() => {
    function onWindowKeyDown(event: KeyboardEvent) {
      if (event.target instanceof Node && overlayRef.current?.contains(event.target)) return;
      handleModalKeyDown(event);
    }
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [handleModalKeyDown]);

  // Making or ending a code, or taking someone out, removes the button that was pressed: keep the focus in the window.
  useEffect(() => {
    if (busy || confirmingRef.current || menuOpenRef.current || dialogRef.current?.contains(document.activeElement)) return;
    (codeRef.current ?? startButtonRef.current ?? closeButtonRef.current)?.focus();
  }, [busy, inviteCode]);

  function applySharing(updated: ProjectSharing) {
    queryClient.setQueryData<ProjectSharing>(['project-sharing', projectId], updated);
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    void queryClient.invalidateQueries({ queryKey: ['project', projectId] });
  }

  function flashCopied(target: 'code' | 'link', announcement: string) {
    setCopiedTarget(target);
    // Reset then set so repeated copies still announce to screen readers.
    setStatusAnnouncement('');
    window.requestAnimationFrame(() => setStatusAnnouncement(announcement));
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedTarget(null), 2000);
  }

  async function handleCopyCode() {
    if (!inviteCode) return;
    if (await copyToClipboard(inviteCode)) {
      setShowFallbackLink(false);
      flashCopied('code', 'pairing code copied');
      return;
    }
    const grid = codeRef.current?.querySelector<HTMLElement>('.pairing-code-grid') ?? codeRef.current;
    selectElementContents(grid);
  }

  async function handleCopyLink() {
    if (!inviteCode) return;
    const link = joinLinkAddress(inviteCode);
    if (await copyToClipboard(link)) {
      setShowFallbackLink(false);
      flashCopied('link', 'link copied');
      return;
    }
    setShowFallbackLink(true);
    window.requestAnimationFrame(() => {
      fallbackLinkRef.current?.focus();
      fallbackLinkRef.current?.select();
    });
  }

  async function handleRename(name: string) {
    await changeOwnName(name === user.name ? '' : name);
    onRenamed();
  }

  async function handleMakeInvite() {
    if (busy) return;
    setBusy(true);
    setActionError('');
    try {
      applySharing(await makeProjectInvite(projectId, expiryChoice.hours));
    } catch (error) {
      setActionError(errorText(error, 'could not create a pairing code.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleEndInvite() {
    if (busy) return;
    setBusy(true);
    setActionError('');
    try {
      applySharing(await endProjectInvite(projectId));
    } catch (error) {
      setActionError(errorText(error, 'could not stop the pairing code.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleRoleChange(member: ProjectMember, role: 'owner' | 'editor') {
    if (busy) return;
    setBusy(true);
    setActionError('');
    try {
      applySharing(await setProjectMemberRole(projectId, member.id, role));
    } catch (error) {
      setActionError(errorText(error, 'could not change the role.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveMember(member: ProjectMember) {
    if (busy) return;
    const confirmed = await askConfirm({
      message: `remove ${member.name} from ${projectName}?`,
      detail: inviteCode
        ? 'they can no longer open this project, and the pairing code stops working.'
        : 'they can no longer open this project.',
      confirmLabel: 'remove',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    setActionError('');
    try {
      await removeProjectMember(projectId, member.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['project-sharing', projectId] }),
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        queryClient.invalidateQueries({ queryKey: ['project', projectId] }),
      ]);
    } catch (error) {
      setActionError(errorText(error, 'could not remove that person.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleLeaveProject() {
    if (busy || !sharing) return;
    const self = sharing.members.find((member) => member.is_you && member.kind === 'account');
    if (!self) return;
    const confirmed = await askConfirm({
      message: `leave ${projectName}?`,
      detail: 'you need a pairing code to join it again.',
      confirmLabel: 'leave',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    setActionError('');
    try {
      await removeProjectMember(projectId, self.id);
      queryClient.removeQueries({ queryKey: ['project-sharing', projectId] });
      queryClient.removeQueries({ queryKey: ['project', projectId] });
      queryClient.removeQueries({ queryKey: ['coding-scheme', projectId] });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      onLeftProject(projectId);
    } catch (error) {
      setActionError(errorText(error, 'could not leave the project.'));
    } finally {
      setBusy(false);
    }
  }

  function handleExpiryTrigger(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    setMemberMenu(null);
    if (expiryMenu) {
      setExpiryMenu(null);
      return;
    }
    setExpiryMenu(triggerMenuAnchor(event.currentTarget, 'expiry'));
  }

  function handleMemberTrigger(event: MouseEvent<HTMLButtonElement>, memberId: string) {
    event.stopPropagation();
    setExpiryMenu(null);
    if (memberMenu?.id === memberId) {
      setMemberMenu(null);
      return;
    }
    setMemberMenu(triggerMenuAnchor(event.currentTarget, memberId));
  }

  const expiryMenuItems: ActionItem[] = expiryOptions.map((option) => ({
    label: option.label,
    hint: option === expiryChoice ? 'now' : undefined,
    disabled: option === expiryChoice,
    run: () => setExpiryHours(option.hours),
  }));

  const menuMember =
    memberMenu && sharing ? sharing.members.find((member) => member.id === memberMenu.id) ?? null : null;

  const memberMenuItems: ActionItem[] =
    menuMember && sharing
      ? memberRowActions(sharing.role, sharing.members, menuMember).map((action) => ({
          label: action.label,
          danger: action.danger,
          divider: action.divider,
          disabled: busy,
          run: () => {
            if (action.kind === 'make_owner') void handleRoleChange(menuMember, 'owner');
            else if (action.kind === 'make_editor') void handleRoleChange(menuMember, 'editor');
            else void handleRemoveMember(menuMember);
          },
        }))
      : [];

  const isOwner = sharing?.role === 'owner';
  // Until someone joins, the window is only about the code.
  const alone = sharing?.members.length === 1 && sharing.members[0].is_you;
  const leave = sharing ? leaveProjectStatus(sharing.members) : { visible: false, allowed: false, reason: null };
  const loadError = sharingQuery.isError ? errorText(sharingQuery.error, 'could not load sharing.') : '';
  const visibleError = actionError || loadError;

  const content = (
    <>
      <div
        className="confirm-overlay share-dialog-overlay"
        onKeyDown={(event) => {
          handleModalKeyDown(event);
          event.stopPropagation();
          event.nativeEvent.stopPropagation();
        }}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget && !confirmingRef.current && !expiryMenu && !memberMenu) {
            onClose();
          }
        }}
        ref={overlayRef}
      >
        <div
          aria-labelledby={titleId}
          aria-modal="true"
          className="confirm-dialog share-dialog"
          ref={dialogRef}
          role="dialog"
        >
          <div className="share-dialog-header">
            <h2 className="share-dialog-title" id={titleId}>
              share {projectName}
            </h2>
            <button
              aria-label="close sharing"
              className="coding-scheme-close"
              onClick={onClose}
              ref={closeButtonRef}
              type="button"
            >
              ×
            </button>
          </div>

          <span aria-live="polite" className="sr-only" role="status">
            {statusAnnouncement}
          </span>

          {sharingQuery.isLoading && !sharing ? (
            <p className="share-dialog-muted">loading…</p>
          ) : null}

          {visibleError ? (
            <p className="editable-name-error share-dialog-error" role="alert">
              {visibleError}
            </p>
          ) : null}

          {sharing ? (
            <>
              {isOwner ? (
                <div className="share-invite">
                  {sharing.invite ? (
                    <div className="share-invite-open">
                      <PairingCode
                        code={sharing.invite.code}
                        codeRef={codeRef}
                        mode="shown"
                        onCopy={() => void handleCopyCode()}
                      />
                      <p className="share-invite-meta">
                        {copiedTarget === 'code' ? 'copied' : formatInviteExpiry(sharing.invite.expires_at)}
                      </p>
                      {nameNeeded ? (
                        <div className="share-invite-meta share-your-name">
                          <span>they see you as</span>
                          <EditableName
                            allowEmpty
                            maxLength={80}
                            onSave={handleRename}
                            renameLabel="the name others see"
                            value={user.display_name ?? user.name}
                          />
                        </div>
                      ) : null}
                      <div className="share-invite-actions">
                        <button
                          className="analysis-pill success share-primary-btn"
                          disabled={busy}
                          onClick={() => void handleCopyLink()}
                          type="button"
                        >
                          {copiedTarget === 'link' ? 'copied' : 'copy link'}
                        </button>
                      </div>
                      {showFallbackLink ? (
                        <input
                          aria-label="invite link"
                          className="share-fallback-link"
                          onFocus={(event) => event.currentTarget.select()}
                          readOnly
                          ref={fallbackLinkRef}
                          type="text"
                          value={joinLinkAddress(sharing.invite.code)}
                        />
                      ) : null}
                      <div className="share-invite-secondary">
                        <button
                          className="analysis-task-link subtle"
                          disabled={busy}
                          onClick={() => void handleMakeInvite()}
                          type="button"
                        >
                          new code
                        </button>
                        <button
                          className="analysis-task-link subtle"
                          disabled={busy}
                          onClick={() => void handleEndInvite()}
                          type="button"
                        >
                          stop
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="share-invite-start">
                      <button
                        className="analysis-pill success share-primary-btn"
                        disabled={busy}
                        onClick={() => void handleMakeInvite()}
                        ref={startButtonRef}
                        type="button"
                      >
                        {busy ? 'creating…' : 'show a pairing code'}
                      </button>
                      {expiryOptions.length > 1 ? (
                        <button
                          aria-expanded={Boolean(expiryMenu)}
                          aria-haspopup="menu"
                          className="analysis-task-link subtle share-expiry-trigger"
                          data-share-expiry-trigger=""
                          disabled={busy}
                          onClick={handleExpiryTrigger}
                          type="button"
                        >
                          {formatExpiryChoice(expiryChoice)}
                        </button>
                      ) : (
                        <span className="share-dialog-muted">{formatExpiryChoice(expiryChoice)}</span>
                      )}
                    </div>
                  )}
                </div>
              ) : null}

              {alone ? null : <div className={`share-people${isOwner ? ' has-divider' : ''}`}>
                <ul className="share-people-list">
                  {sharing.members.map((member) => {
                    const rowActions = memberRowActions(sharing.role, sharing.members, member);
                    const isRowMenuOpen = memberMenu?.id === member.id;
                    const displayName = memberDisplayName(member);
                    return (
                      <li className="share-person-row" key={member.id}>
                        <span className="share-person-name">
                          <span className="share-person-name-text">{displayName}</span>
                          {member.is_you ? <span className="users-row-you">you</span> : null}
                        </span>
                        <span className="share-person-side">
                          <span className="share-person-role">{member.role}</span>
                          {rowActions.length > 0 ? (
                            <button
                              aria-expanded={isRowMenuOpen}
                              aria-haspopup="menu"
                              aria-label={`actions for ${displayName}`}
                              className={`analysis-task-link subtle analysis-task-more share-person-more${
                                isRowMenuOpen ? ' is-open' : ''
                              }`}
                              data-share-member-trigger={member.id}
                              disabled={busy}
                              onClick={(event) => handleMemberTrigger(event, member.id)}
                              title="more actions"
                              type="button"
                            >
                              ⋯
                            </button>
                          ) : null}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>}

              {leave.visible && !alone ? (
                <div className="share-dialog-footer">
                  <button
                    className={`analysis-task-link ${leave.allowed ? 'danger' : 'subtle'}`}
                    disabled={!leave.allowed || busy}
                    onClick={() => void handleLeaveProject()}
                    type="button"
                  >
                    leave project
                  </button>
                  {!leave.allowed && leave.reason ? (
                    <span className="share-leave-reason">{leave.reason}</span>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {expiryMenu ? (
        <FloatingActionMenu
          alignRight={expiryMenu.alignRight}
          anchorTop={expiryMenu.anchorTop}
          compact
          items={expiryMenuItems}
          onClose={() => setExpiryMenu(null)}
          triggerSelector="[data-share-expiry-trigger]"
          x={expiryMenu.x}
          y={expiryMenu.y}
        />
      ) : null}

      {memberMenu && menuMember && memberMenuItems.length > 0 ? (
        <FloatingActionMenu
          alignRight={memberMenu.alignRight}
          anchorTop={memberMenu.anchorTop}
          compact
          items={memberMenuItems}
          key={memberMenu.id}
          onClose={() => setMemberMenu(null)}
          triggerSelector={`[data-share-member-trigger="${CSS.escape(memberMenu.id)}"]`}
          x={memberMenu.x}
          y={memberMenu.y}
        />
      ) : null}

      {confirmDialog}
    </>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
