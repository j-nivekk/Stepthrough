import { useEffect } from 'react';
import { MENUBAR_HEIGHT } from '../../../components/AppMenuBar';
import { useConfirm } from '../../../components/ConfirmDialog';
import { useReadTextQuestion } from '../../../components/ReadTextQuestion';
import { hasText, runTextNotice } from '../../../lib/stepText';
import type { RunText } from '../../../types';
import { useStuck } from '../useStuck';

interface RunTextControlProps {
  text: RunText;
  /** How many steps the run has. */
  total: number;
  /** Whether text can be read on this server; text read before can be searched either way. */
  available: boolean;
  pending: boolean;
  /** What is looked for in the text; null where there is nothing to filter (the pathway). */
  query: string | null;
  onQueryChange: (query: string) => void;
  /** The field is in use, or no longer: so that the text can be fetched before the first key. */
  onFocusChange: (focused: boolean) => void;
  /** Whether the field is in use now. */
  focused: boolean;
  /** How many steps have the words looked for, of how many; null while nothing is looked for. */
  found: { steps: number; of: number } | null;
  onRead: () => void;
  onStop: () => void;
}

/**
 * How far the reading of a run's text is, what to do about it, and a field to find words in it. While it is in use or
 * something is looked for, the field stays in sight: scrolled past, it floats below the bar over the steps.
 */
export function RunTextControl({
  text,
  total,
  available,
  pending,
  query,
  onQueryChange,
  focused,
  onFocusChange,
  found,
  onRead,
  onStop,
}: RunTextControlProps) {
  const [homeRef, scrolledPast] = useStuck<HTMLDivElement>(MENUBAR_HEIGHT);
  const floating = scrolledPast && (focused || Boolean(query?.trim()));
  // A field taken away (for the pathway) while in use says nothing of it.
  const searchable = query !== null && hasText(text);
  useEffect(() => {
    if (!searchable) onFocusChange(false);
  }, [onFocusChange, searchable]);
  const notice = runTextNotice(text, total);
  const action = notice.action && (available || notice.action.does === 'stop') ? notice.action : null;
  const { confirm, dialog } = useConfirm();
  const question = useReadTextQuestion();

  async function read() {
    if (await confirm(question)) onRead();
  }
  return (
    <div className="run-text">
      {notice.label ? (
        <span
          aria-live="polite"
          className={`run-text-note ${notice.kind === 'problem' || notice.kind === 'earlier' ? 'is-warning' : ''}`}
          title={notice.title}
        >
          {notice.label}
        </span>
      ) : null}
      {action ? (
        <button
          className="analysis-task-link subtle"
          disabled={pending}
          onClick={action.does === 'read' ? () => void read() : onStop}
          title={notice.label ? undefined : notice.title}
          type="button"
        >
          {action.label}
        </button>
      ) : null}
      {searchable ? (
        <div className="run-text-home" ref={homeRef}>
          <div className={`run-text-field ${floating ? 'is-floating' : ''}`}>
            <input
              aria-label="find text on the screens"
              className="run-text-find"
              onBlur={() => onFocusChange(false)}
              onChange={(event) => onQueryChange(event.target.value)}
              onFocus={() => onFocusChange(true)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                if (query) onQueryChange('');
                else event.currentTarget.blur(); // so that the shortcuts of the step review work again
              }}
              placeholder="find text"
              title="show only the steps with these words on the screen and mark them on the screenshots; put words that belong together between quotation marks"
              type="search"
              value={query}
            />
            {floating && found ? (
              <span className="run-text-found">
                {found.steps} of {found.of} {found.of === 1 ? 'step' : 'steps'}
                <button className="analysis-task-link subtle" onClick={() => onQueryChange('')} type="button">
                  show all
                </button>
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      {dialog}
    </div>
  );
}
