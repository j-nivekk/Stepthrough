// Presentational parts of the command bar (components/CommandBar.tsx): suggestion rows with match highlights and
// inline /set steppers, live screenshot previews, and the in-bar question panel.

import { useId, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';

import {
  KEYS,
  adjacentValue,
  handlerKey,
  type CommandPreview,
  type CommandSpec,
  type HandlerLookup,
  type Suggestion,
} from '../lib/commands';

export interface BarQuestion {
  message: string;
  detail?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  caution?: boolean;
  answer: (yes: boolean) => void;
}

export interface SuggestionSection {
  section: string;
  entries: Array<{ item: Suggestion; index: number }>;
}

/** Group consecutive suggestions that share a section title; null when the list has no sections. */
export function groupBySection(items: readonly Suggestion[]): SuggestionSection[] | null {
  if (!items.some((item) => item.section)) return null;
  const groups: SuggestionSection[] = [];
  items.forEach((item, index) => {
    const title = item.section ?? '';
    const last = groups[groups.length - 1];
    if (last && last.section === title) last.entries.push({ item, index });
    else groups.push({ section: title, entries: [{ item, index }] });
  });
  return groups;
}

export function HighlightedText({ text, at }: { text: string; at?: readonly number[] }) {
  if (!at?.length) return <>{text}</>;
  const sorted = [...new Set(at)].filter((index) => index >= 0 && index < text.length).sort((a, b) => a - b);
  if (!sorted.length) return <>{text}</>;
  const spans: Array<[number, number]> = [];
  for (const index of sorted) {
    const last = spans[spans.length - 1];
    if (last && index === last[1]) last[1] = index + 1;
    else spans.push([index, index + 1]);
  }
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const [start, end] of spans) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(
      <mark className="command-bar-match" key={start}>
        {text.slice(start, end)}
      </mark>,
    );
    cursor = end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

export function CommandLabel({
  short,
  argLabel,
  label,
  at,
}: {
  short?: readonly string[];
  argLabel?: string;
  label: string;
  at?: readonly number[];
}) {
  return (
    <span className="command-bar-label">
      <span className="command-bar-cmd">
        <HighlightedText at={at} text={label} />
      </span>
      {argLabel ? <span className="command-bar-arg">{argLabel}</span> : null}
      {short?.length ? (
        <span className="command-bar-aliases">
          {short.map((alias) => (
            <span className="command-bar-alias" key={alias}>
              /{alias}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}

export function SuggestionRow({
  item,
  active,
  id,
  onChoose,
  onAdjust,
  canLower,
  canHigher,
}: {
  item: Suggestion;
  active: boolean;
  id: string;
  onChoose: (keepOpen: boolean) => void;
  onAdjust?: (by: 1 | -1) => void;
  canLower?: boolean;
  canHigher?: boolean;
}) {
  const isNumber = item.adjust?.arg?.kind === 'number';
  return (
    <div
      aria-disabled={item.elsewhere ? true : undefined}
      aria-selected={active}
      className={`command-bar-item${item.elsewhere ? ' is-elsewhere' : ''}`}
      id={id}
      onClick={(event) => {
        if (!item.elsewhere) onChoose(event.metaKey || event.ctrlKey);
      }}
      onPointerDown={(event) => event.preventDefault()}
      role="option"
    >
      <CommandLabel argLabel={item.argLabel} at={item.at} label={item.label} short={item.short} />
      <span className="command-bar-note">{item.note}</span>
      {item.elsewhere ? (
        <span className="command-bar-where">{item.elsewhere}</span>
      ) : item.adjust && item.value !== undefined ? (
        active ? (
          <span className="command-bar-stepper" onClick={(event) => event.stopPropagation()}>
            <button
              aria-label={isNumber ? 'lower' : 'previous'}
              className="command-bar-stepper-btn"
              disabled={canLower === false}
              onClick={(event) => {
                event.stopPropagation();
                onAdjust?.(-1);
              }}
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              tabIndex={-1}
              type="button"
            >
              ‹
            </button>
            <span className="command-bar-value">{item.value}</span>
            <button
              aria-label={isNumber ? 'higher' : 'next'}
              className="command-bar-stepper-btn"
              disabled={canHigher === false}
              onClick={(event) => {
                event.stopPropagation();
                onAdjust?.(1);
              }}
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              tabIndex={-1}
              type="button"
            >
              ›
            </button>
          </span>
        ) : (
          <span className="command-bar-value">{item.value}</span>
        )
      ) : item.current ? (
        <span className="command-bar-now">now</span>
      ) : null}
    </div>
  );
}

export function CommandQuestionPanel({
  question,
  nudgeY,
  containerRef,
}: {
  question: BarQuestion;
  nudgeY: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const titleId = useId();
  const detailId = useId();
  const careful = Boolean(question.danger || question.caution);
  const confirmClass = question.danger ? 'is-danger' : question.caution ? 'is-caution' : 'is-accept';

  return (
    <div
      aria-describedby={question.detail ? detailId : undefined}
      aria-labelledby={titleId}
      className={`command-bar-question${question.danger ? ' is-danger' : ''}${question.caution ? ' is-caution' : ''}`}
      ref={containerRef}
      role="alertdialog"
      tabIndex={-1}
    >
      <p className="command-bar-question-message" id={titleId}>
        {question.message}
      </p>
      {question.detail ? (
        <div className="command-bar-question-detail" id={detailId}>
          {question.detail}
        </div>
      ) : null}
      <div className="command-bar-question-actions">
        <button
          className={`command-bar-question-button ${confirmClass}`}
          data-question-action="confirm"
          onClick={() => question.answer(true)}
          onPointerDown={(event) => event.preventDefault()}
          type="button"
        >
          <span>{question.confirmLabel ?? 'confirm'}</span>
          <kbd className={`command-bar-kbd${careful && nudgeY ? ' is-nudged' : ''}`}>{careful ? 'y' : 'enter'}</kbd>
        </button>
        <button
          className="command-bar-question-button"
          data-question-action="cancel"
          onClick={() => question.answer(false)}
          onPointerDown={(event) => event.preventDefault()}
          type="button"
        >
          <span>cancel</span>
          <kbd className="command-bar-kbd">esc</kbd>
        </button>
      </div>
    </div>
  );
}

export function CommandPreviewRail({ preview }: { preview: CommandPreview }) {
  const item = preview.items[0];
  if (!item) return null;
  return (
    <aside aria-label="target preview" className="command-bar-preview-rail">
      {item.imageUrl ? (
        <div className="command-bar-preview-frame is-tall">
          <img alt="" src={item.imageUrl} />
        </div>
      ) : null}
      <div className="command-bar-preview-rail-copy">
        <strong className="command-bar-preview-label">{item.label}</strong>
        {item.title ? <span className="command-bar-preview-title">{item.title}</span> : null}
        {item.meta ? <span className="command-bar-preview-meta">{item.meta}</span> : null}
      </div>
    </aside>
  );
}

export function CommandPreviewStrip({ preview }: { preview: CommandPreview }) {
  const { items, total, heading } = preview;
  if (!items.length) return null;
  const single = items.length === 1 && total === 1;
  const extra = Math.max(0, total - items.length);
  return (
    <div aria-label="target preview" className={`command-bar-preview ${single ? 'is-single' : 'is-multi'}`}>
      <div className="command-bar-preview-inner">
        {single ? (
          <div className="command-bar-preview-single">
            {items[0].imageUrl ? (
              <div className="command-bar-preview-frame">
                <img alt="" src={items[0].imageUrl} />
              </div>
            ) : null}
            <div className="command-bar-preview-copy">
              <span className="command-bar-preview-head">
                <strong className="command-bar-preview-label">{items[0].label}</strong>
                {items[0].title ? <span className="command-bar-preview-title">{items[0].title}</span> : null}
              </span>
              {items[0].meta ? <span className="command-bar-preview-meta">{items[0].meta}</span> : null}
            </div>
          </div>
        ) : (
          <div className="command-bar-preview-multi">
            {heading ? <span className="command-bar-preview-heading">{heading}</span> : null}
            <div className="command-bar-preview-thumbs">
              {items.map((item, index) => (
                <div
                  className="command-bar-preview-thumb-item"
                  key={`${item.imageUrl}-${index}`}
                  title={[item.label, item.title, item.meta].filter(Boolean).join(', ')}
                >
                  <div className="command-bar-preview-frame is-compact">
                    {item.imageUrl ? <img alt="" src={item.imageUrl} /> : null}
                  </div>
                  <span className="command-bar-preview-thumb-caption">
                    <span>{item.label}</span>
                  </span>
                </div>
              ))}
              {extra > 0 ? <span className="command-bar-preview-more">+{extra} more</span> : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function CommandBarList({
  panel,
  items,
  activeIndex,
  listId,
  lookup,
  onChoose,
  onAdjust,
}: {
  panel: 'help' | 'keys' | null;
  items: readonly Suggestion[];
  activeIndex: number;
  listId: string;
  lookup: HandlerLookup;
  onChoose: (item: Suggestion, keepOpen: boolean) => void;
  onAdjust: (spec: CommandSpec, by: 1 | -1) => void;
}) {
  if (panel === 'keys') {
    return (
      <div className="command-bar-list" id={listId}>
        {KEYS.map(([keys, does]) => (
          <div className="command-bar-item" key={keys}>
            <span className="command-bar-label">{keys}</span>
            <span className="command-bar-note">{does}</span>
          </div>
        ))}
      </div>
    );
  }
  if (!items.length) return null;

  function renderRow(item: Suggestion, index: number) {
    const active = index === activeIndex;
    let canLower: boolean | undefined;
    let canHigher: boolean | undefined;
    if (active && item.adjust) {
      const handler = lookup(handlerKey(item.adjust));
      if (handler) {
        canLower = adjacentValue(item.adjust, handler, -1) !== null;
        canHigher = adjacentValue(item.adjust, handler, 1) !== null;
      }
    }
    return (
      <SuggestionRow
        active={active}
        canHigher={canHigher}
        canLower={canLower}
        id={`${listId}-${index}`}
        item={item}
        key={`${item.line}:${item.label}:${index}`}
        onAdjust={item.adjust ? (by) => onAdjust(item.adjust as CommandSpec, by) : undefined}
        onChoose={(keepOpen) => onChoose(item, keepOpen)}
      />
    );
  }

  const sections = groupBySection(items);
  if (sections) {
    return (
      <div className="command-bar-list" id={listId} role="listbox">
        {sections.map(({ section, entries }) => (
          <div aria-label={section} className="command-bar-group" key={section} role="group">
            {section ? <p className="command-bar-group-title">{section}</p> : null}
            {entries.map(({ item, index }) => renderRow(item, index))}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="command-bar-list" id={listId} role="listbox">
      {items.map((item, index) => renderRow(item, index))}
    </div>
  );
}

export function CommandBarDockedHints({
  id,
  adjustSelected,
  modKey,
}: {
  id: string;
  adjustSelected: boolean;
  modKey: string;
}) {
  return (
    <span className="command-bar-status is-hints" id={id}>
      <span className="command-bar-hint-pair">
        {adjustSelected ? (
          <>
            <kbd className="command-bar-kbd">←</kbd>
            <kbd className="command-bar-kbd">→</kbd> change
          </>
        ) : (
          <>
            <kbd className="command-bar-kbd">tab</kbd> complete
          </>
        )}
      </span>
      <span className="command-bar-hint-pair">
        <kbd className="command-bar-kbd">enter</kbd> run
      </span>
      <span className="command-bar-hint-pair command-bar-hint-keep">
        <kbd className="command-bar-kbd">{modKey}</kbd>
        <kbd className="command-bar-kbd">enter</kbd> keep open
      </span>
      <span className="command-bar-hint-pair">
        <kbd className="command-bar-kbd">esc</kbd> close
      </span>
    </span>
  );
}

export function CommandBarFooter({
  adjustSelected,
  modKey,
  onStartDrag,
}: {
  adjustSelected: boolean;
  modKey: string;
  onStartDrag: (event: ReactPointerEvent<HTMLElement>) => void;
}) {
  return (
    <div
      className="command-bar-footer"
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={onStartDrag}
    >
      <span className="command-bar-footer-keys">
        <span className="command-bar-footer-pair">
          <kbd className="command-bar-kbd">↑</kbd>
          <kbd className="command-bar-kbd">↓</kbd> navigate
        </span>
        <span className="command-bar-footer-pair">
          {adjustSelected ? (
            <>
              <kbd className="command-bar-kbd">←</kbd>
              <kbd className="command-bar-kbd">→</kbd> change
            </>
          ) : (
            <>
              <kbd className="command-bar-kbd">tab</kbd> complete
            </>
          )}
        </span>
        <span className="command-bar-footer-pair">
          <kbd className="command-bar-kbd">enter</kbd> run
        </span>
        <span className="command-bar-footer-pair command-bar-hint-keep">
          <kbd className="command-bar-kbd">{modKey}</kbd>
          <kbd className="command-bar-kbd">enter</kbd> keep open
        </span>
      </span>
      <span className="command-bar-footer-pair">
        <kbd className="command-bar-kbd">esc</kbd> close
      </span>
    </div>
  );
}
