import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { checkExternalAccounts, getExternalAccountsStatus } from '../../api';
import { deletionDateHasCome, externalLabel, externalTagProblem, utcDay } from '../../lib/externalAccounts';
import { formatRelativeTime } from '../../lib/formatters';
import type { ExternalAccountsInfo, ExternalAccountsStatus } from '../../types';
import { useServerSettings } from './ServerSettingsPanel';

const TAG_PATTERN = /^[\w.-]{1,60}$/;

function splitTags(text: string): string[] {
  return text.split(/[,\s]+/).map((tag) => tag.trim()).filter(Boolean);
}

/** How the other system's database last answered, in a line. */
export function describeStatus(status: ExternalAccountsStatus, nowMs: number): string {
  if (status.reachable === null) return 'not asked since the server started.';
  const when = status.checked_at ? formatRelativeTime(status.checked_at, nowMs) : 'lately';
  if (status.reachable) {
    const names = status.names === null ? '' : `; the view lists ${status.names} ${status.names === 1 ? 'name' : 'names'}`;
    return `answered ${when}${names}.`;
  }
  return `could not be reached ${when}: ${(status.problem ?? 'no details').split('\n')[0]}`;
}

/**
 * Signing in with another system's accounts, such as 4CAT (backend/app/external_accounts.py), for administrators:
 * pausing it, making accounts at a first sign-in with the tags and deletion date they get, and whether its database
 * answers. Saved for everyone at once, as the server's settings are. Only shown where the server allows it.
 */
export function ExternalAccountsSettings({ external }: { external: ExternalAccountsInfo }) {
  const label = externalLabel(external);
  const queryClient = useQueryClient();
  const { settings, save, message, pending } = useServerSettings();
  const statusQuery = useQuery({ queryKey: ['external-accounts'], queryFn: getExternalAccountsStatus });
  const check = useMutation({
    mutationFn: checkExternalAccounts,
    onSuccess: (status: ExternalAccountsStatus) => queryClient.setQueryData(['external-accounts'], status),
  });
  const savedTags = settings?.external_accounts_tags?.value ?? [];
  const saved = savedTags.join(', ');
  const [tags, setTags] = useState(saved);
  useEffect(() => setTags(saved), [saved]);

  const paused = settings?.external_accounts_paused;
  const create = settings?.external_accounts_create;
  const deleteAfter = settings?.external_accounts_delete_after;
  if (!paused || !create || !deleteAfter) return null;

  const tagList = splitTags(tags);
  const tagIssue =
    tagList.find((tag) => !TAG_PATTERN.test(tag)) !== undefined
      ? 'tags use letters, digits, - _ and . only.'
      : externalTagProblem(tagList, label);

  function saveTags() {
    if (tagIssue || tagList.join(', ') === saved) return;
    save({ external_accounts_tags: tagList });
  }

  function saveSession(changes: { external_accounts_paused: boolean }) {
    // the login page says whether sign-ins through it are paused: asked again once the server has the change
    save(changes, () => void queryClient.invalidateQueries({ queryKey: ['session'] }));
  }

  const status = statusQuery.data;
  const nowMs = Date.now();
  const dateHasCome = create.value && deletionDateHasCome(deleteAfter.value, nowMs);
  return (
    <section className="analysis-column users-server-column">
      <div className="analysis-column-head">
        <p>{label} accounts</p>
      </div>
      <div className="analysis-divider" />
      <div className="analysis-parameter-box">
        <div className="analysis-parameter-group">
          <div className="analysis-mode-row">
            <span>signing in</span>
            <div className="analysis-mode-toggle">
              {([false, true] as const).map((option) => (
                <button
                  aria-pressed={paused.value === option}
                  className={`analysis-mode-button ${paused.value === option ? 'active' : ''}`}
                  disabled={pending}
                  key={String(option)}
                  onClick={() => paused.value !== option && saveSession({ external_accounts_paused: option })}
                  type="button"
                >
                  {option ? 'paused' : 'on'}
                </button>
              ))}
            </div>
          </div>
          <span className="analysis-parameter-annotation">
            people with a {label} account sign in with its name and password, checked against {label}'s database.
            paused: they cannot, and stepthrough does not contact that database; whoever is signed in stays so.
            stepthrough's own accounts, administrators included, are not affected.
          </span>
        </div>

        <div className="analysis-parameter-group">
          <div className="analysis-mode-row">
            <span>at a first sign-in</span>
            <div className="analysis-mode-toggle">
              {([true, false] as const).map((option) => (
                <button
                  aria-pressed={create.value === option}
                  className={`analysis-mode-button ${create.value === option ? 'active' : ''}`}
                  disabled={pending}
                  key={String(option)}
                  onClick={() => create.value !== option && save({ external_accounts_create: option })}
                  type="button"
                >
                  {option ? 'make one' : 'turn away'}
                </button>
              ))}
            </div>
          </div>
          <span className="analysis-parameter-annotation">
            {create.value
              ? `someone with a ${label} account and none here gets one when they first sign in, with the tags and date below.`
              : `someone with a ${label} account and none here is asked to contact an administrator, who adds them with the password set to ${label}.`}{' '}
            a {label} password never opens an account here that has a stepthrough password of its own.
          </span>
        </div>

        <div className="analysis-parameter-group">
          <label className="analysis-parameter-row">
            <span>their tags</span>
            <input
              className="users-control"
              onBlur={saveTags}
              onChange={(event) => setTags(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
              placeholder="none"
              spellCheck={false}
              value={tags}
            />
          </label>
          <span className="analysis-parameter-annotation">
            for accounts made at a first sign-in. separate with commas. not admin, shared or visitor: those keep a
            stepthrough password.
          </span>
          {tagIssue ? <p className="analysis-guidance-copy users-error">{tagIssue}</p> : null}
        </div>

        <div className="analysis-parameter-group">
          <label className="analysis-parameter-row">
            <span>deleted on</span>
            <input
              className="users-control"
              min={utcDay(nowMs, 1)}
              onChange={(event) => save({ external_accounts_delete_after: event.target.value || null })}
              type="date"
              value={deleteAfter.value ?? ''}
            />
          </label>
          <span className="analysis-parameter-annotation">
            for accounts made at a first sign-in, with the projects only they own. empty: kept until an administrator
            deletes them.
          </span>
          {dateHasCome ? (
            <p className="analysis-guidance-copy warning">
              this date has come, so no accounts are made at a first sign-in any more until it is changed.
            </p>
          ) : null}
        </div>

        <div className="analysis-parameter-group">
          <div className="analysis-parameter-row">
            <span>database</span>
            <button
              className="analysis-task-link subtle"
              disabled={check.isPending}
              onClick={() => check.mutate()}
              title={`connect to ${label}'s database now and count the names in its view`}
              type="button"
            >
              {check.isPending ? 'checking…' : 'check now'}
            </button>
          </div>
          <span className={`analysis-parameter-annotation ${status?.reachable === false ? 'users-error' : ''}`}>
            {status ? describeStatus(status, nowMs) : statusQuery.isError ? statusQuery.error.message.toLocaleLowerCase() : 'loading…'}
          </span>
          {check.isError ? (
            <p className="analysis-guidance-copy users-error">could not check: {check.error.message.toLocaleLowerCase()}</p>
          ) : null}
        </div>
      </div>
      {message && (
        <p className={`analysis-guidance-copy ${message.tone === 'error' ? 'users-error' : ''}`}>{message.text}</p>
      )}
    </section>
  );
}
