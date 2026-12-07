import { useEffect, useState } from 'react';
import { deleteUser, newUserLink, transferProjects, updateUser } from '../../api';
import { externalLabel, externalTagProblem, isExternal } from '../../lib/externalAccounts';
import { formatCalendarDate, formatRelativeTime } from '../../lib/formatters';
import { tagProblem } from '../../lib/visitors';
import type { AdminUser, ExternalAccountsInfo, PasswordSource, UserLink } from '../../types';
import { LinkBox } from './LinkBox';

function splitTags(text: string): string[] {
  return text.split(/[,\s]+/).map((tag) => tag.trim()).filter(Boolean);
}

function describeAccess(user: AdminUser, label: string): string {
  if (user.is_disabled) return 'switched off';
  if (isExternal(user)) return `${label} password`;
  if (user.has_password) return user.open_link === 'reset' ? 'password set · reset link open' : 'password set';
  return user.open_link ? 'invited' : 'no password yet';
}

export function describeUser(user: AdminUser, nowMs: number, label = 'external'): string {
  if (user.is_builtin) {
    return `built-in account of projects made before logins · ${user.project_count} ${user.project_count === 1 ? 'project' : 'projects'}`;
  }
  return [
    user.display_name,
    user.tags.length ? user.tags.join(', ') : 'no tags',
    describeAccess(user, label),
    `${user.project_count} ${user.project_count === 1 ? 'project' : 'projects'}`,
    user.delete_after ? `deleted on ${formatCalendarDate(user.delete_after)}` : null,
    user.last_seen_at ? `seen ${formatRelativeTime(user.last_seen_at, nowMs)}` : 'never logged in',
  ]
    .filter(Boolean)
    .join(' · ');
}

type RowMode = 'idle' | 'edit' | 'delete';

export interface UserRowProps {
  currentUserId: string;
  /** Another system whose accounts may sign in here, such as 4CAT (only on servers that allow it). */
  external?: ExternalAccountsInfo | null;
  /** Selecting several people: a checkbox instead of the row's own actions. */
  selectMode?: boolean;
  selected?: boolean;
  onToggleSelected?: () => void;
  nowMs: number;
  user: AdminUser;
  onChanged: (message?: string) => void;
}

export function UserRow({ currentUserId, external = null, nowMs, user, onChanged, selectMode, selected, onToggleSelected }: UserRowProps) {
  const isSelf = user.id === currentUserId;
  const label = externalLabel(external);
  const externalAccount = isExternal(user);
  const [mode, setMode] = useState<RowMode>('idle');
  const [link, setLink] = useState<UserLink | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [tags, setTags] = useState('');
  const [deleteAfter, setDeleteAfter] = useState('');
  const [notes, setNotes] = useState('');
  const [source, setSource] = useState<PasswordSource>('local');
  const [confirmText, setConfirmText] = useState('');

  useEffect(() => {
    if (selectMode) setMode('idle');
  }, [selectMode]);

  async function act(action: () => Promise<string | void>) {
    setPending(true);
    setError('');
    try {
      const message = await action();
      onChanged(message || undefined);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.');
      return false;
    } finally {
      setPending(false);
    }
  }

  function startEditing() {
    setDisplayName(user.display_name ?? '');
    setTags(user.tags.join(', '));
    setDeleteAfter(user.delete_after ?? '');
    setNotes(user.notes ?? '');
    setSource(user.password_source ?? 'local');
    setError('');
    setMode('edit');
  }

  // shared and visitor never go together, nor either on an administrator; nor any of them on an account with the
  // other system's password (the server refuses both too)
  const tagIssue =
    mode === 'edit'
      ? tagProblem(splitTags(tags)) ?? (source === 'external' ? externalTagProblem(splitTags(tags), label) : null)
      : null;
  // where the password lives can be chosen while the other system's accounts may sign in, and an account that has
  // its password there can always be given one here again
  const sourceChoice = Boolean(external) || externalAccount;

  async function saveEdits(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (tagIssue) return;
    const saved = await act(async () => {
      await updateUser(user.id, {
        display_name: displayName.trim() || null,
        tags: splitTags(tags),
        delete_after: deleteAfter || null,
        notes: notes.trim() || null,
        ...(source !== (user.password_source ?? 'local') ? { password_source: source } : {}),
      });
    });
    if (saved) setMode('idle');
  }

  async function makeLink() {
    await act(async () => {
      setLink(await newUserLink(user.id));
    });
  }

  async function confirmDelete(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      setMode('idle');
      return;
    }
    if (event.key !== 'Enter' || confirmText.trim().toLowerCase() !== 'delete') return;
    await act(async () => {
      const { deleted_projects: projects } = await deleteUser(user.id);
      return `deleted ${user.name}${projects.length ? ` and ${projects.length} ${projects.length === 1 ? 'project' : 'projects'}` : ''}.`;
    });
  }

  const action = 'analysis-task-link subtle';
  return (
    <div
      className={`users-row ${user.is_disabled ? 'switched-off' : ''} ${mode !== 'idle' ? 'open' : ''} ${
        selectMode ? 'selecting' : ''
      } ${selected ? 'selected' : ''} ${user.is_builtin ? 'builtin' : ''}`}
    >
      <div className="users-row-line">
        {selectMode && (
          <label className="analysis-task-select-toggle users-row-check" title={user.is_builtin ? 'the built-in account cannot be changed' : undefined}>
            <input
              checked={Boolean(selected)}
              disabled={user.is_builtin}
              onChange={() => onToggleSelected?.()}
              type="checkbox"
            />
            <span className="analysis-task-select-copy">select {user.name}</span>
          </label>
        )}
        <div
          className="users-row-copy"
          onClick={selectMode && !user.is_builtin ? () => onToggleSelected?.() : undefined}
        >
          <span className="users-row-name">
            {user.name}
            {isSelf && <span className="users-row-you">you</span>}
            {externalAccount && (
              <span className="users-row-source" title={`signs in with a ${label} password`}>
                {label}
              </span>
            )}
          </span>
          <span className="users-row-meta">{describeUser(user, nowMs, label)}</span>
        </div>
        {!selectMode && user.is_builtin && user.project_count > 0 && (
          <div className="users-row-actions">
            <button
              className={action}
              disabled={pending}
              onClick={() =>
                void act(async () => {
                  const { moved } = await transferProjects(user.id, currentUserId);
                  return `${moved} ${moved === 1 ? 'project is' : 'projects are'} now yours, in your project list.`;
                })
              }
              title="projects made before logins belong to the built-in account; take them into your own list"
              type="button"
            >
              take over its projects
            </button>
          </div>
        )}
        {!selectMode && !user.is_builtin && (
          <div className="users-row-actions">
            <button className={action} onClick={startEditing} type="button">
              edit
            </button>
            {!externalAccount && (
              <button
                className={action}
                disabled={pending}
                onClick={() => void makeLink()}
                title="a link to set a password; earlier links stop working"
                type="button"
              >
                {user.has_password ? 'reset link' : 'new link'}
              </button>
            )}
            {!isSelf && (
              <button
                className={action}
                disabled={pending}
                onClick={() => void act(async () => { await updateUser(user.id, { is_disabled: !user.is_disabled }); })}
                type="button"
              >
                {user.is_disabled ? 'switch on' : 'switch off'}
              </button>
            )}
            {!isSelf && (
              <button
                className="analysis-task-link danger"
                onClick={() => {
                  setConfirmText('');
                  setMode('delete');
                }}
                type="button"
              >
                delete
              </button>
            )}
          </div>
        )}
      </div>

      {mode === 'edit' && (
        <form className="analysis-parameter-box users-editor" onSubmit={saveEdits}>
          <label className="analysis-parameter-row">
            <span>display name</span>
            <input className="users-control" onChange={(e) => setDisplayName(e.target.value)} placeholder="none" value={displayName} />
          </label>
          <label className="analysis-parameter-row">
            <span>tags</span>
            <input
              className="users-control"
              onChange={(e) => setTags(e.target.value)}
              placeholder="none"
              spellCheck={false}
              value={tags}
            />
          </label>
          {tagIssue ? <p className="analysis-guidance-copy users-error">{tagIssue}</p> : null}
          <label className="analysis-parameter-row">
            <span>deleted on</span>
            <input className="users-control" onChange={(e) => setDeleteAfter(e.target.value)} type="date" value={deleteAfter} />
          </label>
          {sourceChoice && (
            <>
              <div className="analysis-mode-row">
                <span>password</span>
                <div className="analysis-mode-toggle">
                  {(['local', 'external'] as const).map((option) => (
                    <button
                      aria-pressed={source === option}
                      className={`analysis-mode-button ${source === option ? 'active' : ''}`}
                      disabled={option === 'external' && !external}
                      key={option}
                      onClick={() => setSource(option)}
                      type="button"
                    >
                      {option === 'local' ? 'stepthrough' : label}
                    </button>
                  ))}
                </div>
              </div>
              {source !== (user.password_source ?? 'local') ? (
                <p className="analysis-guidance-copy">
                  {source === 'external'
                    ? `saving logs ${user.name} out and removes their stepthrough password and any open link. they sign in with their ${label} name and password.`
                    : `saving logs ${user.name} out. give them a new link afterwards to choose a stepthrough password.`}
                </p>
              ) : null}
            </>
          )}
          <label className="analysis-parameter-row">
            <span>notes</span>
            <input
              className="users-control"
              onChange={(e) => setNotes(e.target.value)}
              placeholder="only administrators see these"
              value={notes}
            />
          </label>
          <div className="users-editor-actions">
            <button className={action} onClick={() => setMode('idle')} type="button">
              cancel
            </button>
            <button className="analysis-pill success" disabled={pending || Boolean(tagIssue)} type="submit">
              {pending ? 'saving…' : 'save'}
            </button>
          </div>
        </form>
      )}

      {mode === 'delete' && (
        <div className="users-confirm">
          <input
            aria-label="type delete to confirm"
            autoComplete="off"
            autoFocus
            className="users-confirm-input"
            disabled={pending}
            onChange={(e) => setConfirmText(e.target.value)}
            onKeyDown={(e) => void confirmDelete(e)}
            placeholder="type delete"
            spellCheck={false}
            value={confirmText}
          />
          <p className="analysis-guidance-copy">
            deletes {user.name}
            {user.project_count > 0 ? ` and the projects only they own (${user.project_count} at most)` : ''}. cannot be
            undone. press enter to confirm, or{' '}
            <button className="analysis-task-link subtle users-inline-link" onClick={() => setMode('idle')} type="button">
              cancel
            </button>
            .
          </p>
        </div>
      )}

      {link && <LinkBox link={link} name={user.name} onDismiss={() => setLink(null)} />}
      {error && <p className="analysis-guidance-copy users-error">{error}</p>}
    </div>
  );
}
