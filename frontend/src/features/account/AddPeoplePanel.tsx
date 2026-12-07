import { useRef, useState } from 'react';
import { createUser, importUsers } from '../../api';
import { downloadText, linksCsv } from '../../lib/accountLinks';
import { externalLabel, externalTagProblem } from '../../lib/externalAccounts';
import { formatCalendarDate } from '../../lib/formatters';
import { listTagProblems, tagProblem, visitorDeletionDate, visitorRowsWithoutDate } from '../../lib/visitors';
import { useServerSettings } from './ServerSettingsPanel';
import type { ExternalAccountsInfo, PasswordSource, UserImportResult, UserLink } from '../../types';
import { LinkBox } from './LinkBox';

type Source = 'list' | 'person';

// The layout of 4CAT's bulk user import, with one row per kind of entry.
const EXAMPLE_LIST = [
  'name,expires,tags,password,notes',
  'jdoe,2027-02-01,group-a,,',
  'asmith,2027-02-01,group-a group-b,,two tags: separate them with a space',
  'mlee,,,,no date: kept until an administrator deletes the account',
].join('\n') + '\n';

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Rows in a list, not counting the header: enough to label the button, the server reads it properly. */
function countRows(text: string): number {
  return Math.max(0, text.split(/\r?\n/).filter((line) => line.trim()).length - 1);
}

export interface AddPeoplePanelProps {
  /** Another system whose accounts may sign in here, such as 4CAT (only on servers that allow it). */
  external?: ExternalAccountsInfo | null;
  onChanged: () => Promise<unknown>;
}

/** The left column of the admin panel: one form, laid out like the analysis parameters, that imports a list
 *  (the usual way) or adds one person, with the tags and deletion date chosen before the button. */
export function AddPeoplePanel({ external = null, onChanged }: AddPeoplePanelProps) {
  const externalName = externalLabel(external);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [source, setSource] = useState<Source>('list');
  const [file, setFile] = useState<{ file: File; rows: number; text: string } | null>(null);
  const [name, setName] = useState('');
  const [tags, setTags] = useState('');
  const [deleteAfter, setDeleteAfter] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState<{ name: string; link: UserLink } | null>(null);
  // One person can sign in with the other system's password instead of getting a link (only where that is on).
  const [passwordSource, setPasswordSource] = useState<PasswordSource>('local');
  const [addedExternal, setAddedExternal] = useState<string | null>(null);
  const asExternal = Boolean(external) && source === 'person' && passwordSource === 'external';
  const [imported, setImported] = useState<UserImportResult | null>(null);

  async function chooseFile(chosen: File | undefined) {
    const text = chosen ? await chosen.text() : '';
    setFile(chosen ? { file: chosen, rows: countRows(text), text } : null);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError('');
    try {
      if (source === 'list' && file) {
        setImported(await importUsers(file.file, tags, deleteAfter));
        setAdded(null);
        setAddedExternal(null);
        setFile(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
      } else if (source === 'person' && name.trim()) {
        const result = await createUser({
          name: name.trim(),
          tags: tagList,
          delete_after: deleteAfter || null,
          ...(asExternal ? { password_source: 'external' as const } : {}),
        });
        setAdded(result.link ? { name: result.user.name, link: result.link } : null);
        setAddedExternal(result.link ? null : result.user.name);
        setImported(null);
        setName('');
      }
      await onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work.');
    } finally {
      setPending(false);
    }
  }

  // Shared and visitor never go together, nor either on an administrator: the tags for everyone are checked on
  // their own, and a list row by row (the server skips such rows; this says so before the list is sent).
  const tagList = tags.split(/[,\s]+/).map((tag) => tag.trim()).filter(Boolean);
  const tagIssue = tagProblem(tagList) ?? (asExternal ? externalTagProblem(tagList, externalName) : null);
  const rowIssues = source === 'list' && file && !tagIssue ? listTagProblems(file.text, tagList) : [];
  const ready = !tagIssue && (source === 'list' ? Boolean(file) : Boolean(name.trim()));
  // Visitor accounts without a date get the visitors' one (the setting below): said before they are made.
  const { settings } = useServerSettings();
  const visitorDate = deleteAfter ? null : visitorDeletionDate(settings?.visitor_account_days.value);
  const undatedVisitors = !visitorDate
    ? 0
    : source === 'list'
      ? file
        ? visitorRowsWithoutDate(file.text, tagList)
        : 0
      : tagList.includes('visitor')
        ? 1
        : 0;
  const label =
    source === 'list'
      ? pending
        ? 'importing…'
        : file
          ? `import ${plural(file.rows, 'person', 'people')}`
          : 'import'
      : pending
        ? 'adding…'
        : name.trim()
          ? `add ${name.trim()}`
          : 'add';
  const importLinks = imported?.created.filter((row) => row.link) ?? [];

  return (
    <section className="analysis-column users-add-column">
      <div className="analysis-column-head">
        <p>add people</p>
      </div>
      <div className="analysis-divider" />

      <form className="users-add-form" onSubmit={handleSubmit}>
        <div className="analysis-parameter-box">
          <div className="analysis-parameter-group">
            <div className="analysis-mode-row">
              <span>from</span>
              <div className="analysis-mode-toggle">
                {(['list', 'person'] as const).map((option) => (
                  <button
                    aria-pressed={source === option}
                    className={`analysis-mode-button ${source === option ? 'active' : ''}`}
                    key={option}
                    onClick={() => setSource(option)}
                    type="button"
                  >
                    {option === 'list' ? 'a list' : 'one person'}
                  </button>
                ))}
              </div>
            </div>
            <span className="analysis-parameter-annotation">
              {source === 'list'
                ? 'the usual way: a whole group at once.'
                : 'a single account, such as a new administrator.'}
            </span>
          </div>

          {source === 'list' ? (
            <div className="analysis-parameter-group">
              <div className="analysis-parameter-row">
                <span>list</span>
                <button
                  className="users-control users-file-button"
                  onClick={() => fileInputRef.current?.click()}
                  title={file?.file.name}
                  type="button"
                >
                  {file ? file.file.name : 'choose a csv file…'}
                </button>
              </div>
              <span className="analysis-parameter-annotation">
                a <code className="app-settings-code">name</code> column, as 4cat uses; optionally{' '}
                <code className="app-settings-code">expires</code>, <code className="app-settings-code">tags</code>,{' '}
                <code className="app-settings-code">password</code> and <code className="app-settings-code">notes</code>.
                passwords in the list are kept as given.
              </span>
              <input
                accept=".csv,.tsv,.txt,text/csv"
                className="users-file-input"
                onChange={(event) => void chooseFile(event.target.files?.[0])}
                ref={fileInputRef}
                type="file"
              />
            </div>
          ) : (
            <>
              <div className="analysis-parameter-group">
                <label className="analysis-parameter-row">
                  <span>name</span>
                  <input
                    autoCapitalize="none"
                    className="users-control"
                    onChange={(event) => setName(event.target.value)}
                    placeholder="what they log in with"
                    spellCheck={false}
                    value={name}
                  />
                </label>
                {external ? (
                  asExternal ? (
                    <span className="analysis-parameter-annotation">the name they have in {externalName}.</span>
                  ) : null
                ) : (
                  <span className="analysis-parameter-annotation">they get a link to choose their own password.</span>
                )}
              </div>
              {external ? (
                <div className="analysis-parameter-group">
                  <div className="analysis-mode-row">
                    <span>password</span>
                    <div className="analysis-mode-toggle">
                      {(['local', 'external'] as const).map((option) => (
                        <button
                          aria-pressed={passwordSource === option}
                          className={`analysis-mode-button ${passwordSource === option ? 'active' : ''}`}
                          key={option}
                          onClick={() => setPasswordSource(option)}
                          type="button"
                        >
                          {option === 'local' ? 'a link' : externalName}
                        </button>
                      ))}
                    </div>
                  </div>
                  <span className="analysis-parameter-annotation">
                    {asExternal
                      ? `they sign in with their ${externalName} password, so there is no link to send.`
                      : 'they get a link to choose their own password.'}
                  </span>
                </div>
              ) : null}
            </>
          )}

          <div className="analysis-parameter-group">
            <label className="analysis-parameter-row">
              <span>tags</span>
              <input
                className="users-control"
                onChange={(event) => setTags(event.target.value)}
                placeholder="none"
                spellCheck={false}
                value={tags}
              />
            </label>
            <span className="analysis-parameter-annotation">
              {source === 'list' ? "for everyone, on top of a row's own tags. " : ''}separate with commas. admin: an
              administrator. shared: one login for a group. visitor: shared, with projects deleted after a while.
            </span>
            {tagIssue ? <p className="analysis-guidance-copy users-error">{tagIssue}</p> : null}
          </div>

          <div className="analysis-parameter-group">
            <label className="analysis-parameter-row">
              <span>deleted on</span>
              <input
                className="users-control"
                onChange={(event) => setDeleteAfter(event.target.value)}
                type="date"
                value={deleteAfter}
              />
            </label>
            <span className="analysis-parameter-annotation">
              {source === 'list' ? "unless a row has its own expires date. " : ''}without a date, the account is kept until
              an administrator deletes it.
              {undatedVisitors && visitorDate
                ? ` ${source === 'list' ? plural(undatedVisitors, 'visitor account', 'visitor accounts') : 'a visitor account'} without one ${undatedVisitors === 1 ? 'is' : 'are'} deleted on ${formatCalendarDate(visitorDate)}.`
                : ''}
            </span>
          </div>
        </div>

        {source === 'list' && (
          <p className="analysis-guidance-copy">
            starting a list?{' '}
            <button
              className="analysis-task-link users-inline-link"
              onClick={() => downloadText('stepthrough-people.csv', EXAMPLE_LIST)}
              type="button"
            >
              download an example
            </button>{' '}
            to fill in. a spreadsheet can save it as csv.
          </p>
        )}

        {rowIssues.length > 0 && (
          <div className="users-list-issues">
            <p className="analysis-guidance-copy warning">
              {plural(rowIssues.length, 'row', 'rows')} would be skipped:
            </p>
            {rowIssues.slice(0, 8).map((issue) => (
              <p className="analysis-guidance-copy users-error" key={issue.row}>
                row {issue.row}
                {issue.name ? ` (${issue.name})` : ''}: {issue.problem}
              </p>
            ))}
            {rowIssues.length > 8 ? <p className="analysis-guidance-copy">and {rowIssues.length - 8} more.</p> : null}
          </div>
        )}

        <button className="analysis-pill success analysis-run-button" disabled={!ready || pending} type="submit">
          {label}
        </button>
        {error && <p className="analysis-guidance-copy users-error">{error}</p>}
      </form>

      {added && <LinkBox link={added.link} name={added.name} onDismiss={() => setAdded(null)} />}
      {addedExternal && (
        <p className="analysis-guidance-copy users-notice">
          added {addedExternal}. they sign in with their {externalName} name and password.
        </p>
      )}

      {imported && (
        <div className="users-result">
          <p className="users-result-summary">
            {[
              `made ${plural(imported.created.length, 'account', 'accounts')}`,
              imported.existing.length ? `${imported.existing.length} already existed` : null,
              imported.errors.length ? `${plural(imported.errors.length, 'row', 'rows')} skipped` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {importLinks.length > 0 && (
            <>
              <p className="analysis-guidance-copy">
                each new person needs their link to choose a password. links work once, for 14 days, and are only
                shown now.
              </p>
              <button
                className="analysis-pill success"
                onClick={() => downloadText('stepthrough-links.csv', linksCsv(importLinks))}
                type="button"
              >
                download the {plural(importLinks.length, 'link', 'links')} (csv)
              </button>
            </>
          )}
          {imported.existing.length > 0 && (
            <p className="analysis-guidance-copy">left as they were: {imported.existing.join(', ')}.</p>
          )}
          {imported.weak_passwords.length > 0 && (
            <p className="analysis-guidance-copy warning">
              kept the passwords from the list for {plural(imported.weak_passwords.length, 'person', 'people')}, although
              they would not be allowed as new ones (common, short or containing the name):{' '}
              {imported.weak_passwords.join(', ')}. they can change them in their account.
            </p>
          )}
          {imported.errors.map((problem) => (
            <p className="analysis-guidance-copy users-error" key={problem.row}>
              row {problem.row}
              {problem.name ? ` (${problem.name})` : ''}: {problem.message}
            </p>
          ))}
          <button className="analysis-task-link subtle users-result-close" onClick={() => setImported(null)} type="button">
            done
          </button>
        </div>
      )}
    </section>
  );
}
