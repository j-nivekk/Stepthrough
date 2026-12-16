import { Fragment } from 'react';

import {
  dimensionTooltip,
  groupStepTags,
  stepTagsSummary,
  tagTooltip,
  type GroupedStepTags,
} from '../lib/coding';
import type { CandidateFrame } from '../types';
import { useCoding } from './CodingProvider';
import { useStepNumbers } from './StepNumbers';

/**
 * Shared chips for a step's tags in scheme order. A dimension with a short name renders as one chip
 * holding the short name in quieter text followed by its comma-separated tags; a dimension without a
 * short name renders one chip per tag, exactly as before.
 */
function StepTagChips({ groups }: { groups: readonly GroupedStepTags[] }) {
  return (
    <>
      {groups.map(({ dimension, tags }) => {
        if (!dimension.short_name) {
          return (
            <Fragment key={dimension.id}>
              {tags.map((tag) => (
                <span className="step-tag-chip" key={tag.id} title={tagTooltip(dimension, tag)}>
                  {tag.name}
                </span>
              ))}
            </Fragment>
          );
        }
        return (
          <span
            className={`step-tag-chip step-tag-chip-grouped ${tags.length > 1 ? 'has-many' : ''}`}
            key={dimension.id}
          >
            <span className="step-tag-dim" title={dimensionTooltip(dimension)}>
              {dimension.short_name}
            </span>
            {tags.map((tag, index) => (
              <span className="step-tag-item" key={tag.id}>
                <span className="step-tag-value" title={tagTooltip(dimension, tag)}>
                  {tag.name}
                </span>
                {index < tags.length - 1 ? <span aria-hidden="true">,</span> : null}
              </span>
            ))}
          </span>
        );
      })}
    </>
  );
}

/**
 * Quiet tag chips and a trigger on a step card. Renders nothing at all until the project has at
 * least one dimension, so cards stay identical for researchers who do not use a coding scheme.
 */
export function StepCardTags({ candidate }: { candidate: CandidateFrame }) {
  const { scheme, hasDimensions, openTagPopover } = useCoding();
  const called = useStepNumbers()(candidate);
  if (!hasDimensions) return null;

  const groups = groupStepTags(scheme, candidate.tags);
  const hasTags = groups.length > 0;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <div className={`step-card-tags ${hasTags ? 'has-tags' : 'is-empty'}`} onClick={stop} onPointerDown={stop}>
      <StepTagChips groups={groups} />
      <button
        aria-haspopup="dialog"
        aria-label={hasTags ? `edit tags for ${called.name}` : `add tags to ${called.name}`}
        className={`inline-link-button step-tag-trigger ${hasTags ? 'is-compact' : ''}`}
        data-tag-trigger=""
        onClick={(event) => {
          stop(event);
          openTagPopover([candidate.id], event.currentTarget);
        }}
        title={hasTags ? 'edit tags (t)' : 'add tags (t)'}
        type="button"
      >
        {hasTags ? '+' : 'tags'}
      </button>
    </div>
  );
}

/**
 * Tag trigger and chips in a list row, sitting beside stacking and phase.
 * Renders nothing until the project has at least one dimension.
 */
export function StepRowTags({ candidate }: { candidate: CandidateFrame }) {
  const { scheme, hasDimensions, openTagPopover } = useCoding();
  const called = useStepNumbers()(candidate);
  if (!hasDimensions) return null;

  const groups = groupStepTags(scheme, candidate.tags);
  const hasTags = groups.length > 0;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  const summary = stepTagsSummary(groups);

  return (
    <div className="step-row-tags" onClick={stop} onPointerDown={stop}>
      <button
        aria-haspopup="dialog"
        aria-label={`tags for ${called.name}: ${summary}`}
        className={`inline-link-button screen-choice-trigger step-row-tags-trigger ${hasTags ? 'chosen has-tags' : ''}`}
        data-tag-trigger=""
        onClick={(event) => {
          stop(event);
          openTagPopover([candidate.id], event.currentTarget);
        }}
        title={hasTags ? `tags: ${summary} (t)` : 'add tags (t)'}
        type="button"
      >
        <span className="screen-choice-prefix">tags:</span>
        {hasTags ? (
          <span className="step-row-tag-chips">
            <StepTagChips groups={groups} />
          </span>
        ) : (
          <span className="screen-choice-value">none</span>
        )}
      </button>
    </div>
  );
}

/**
 * Tags field beside the notes in the gallery inspector.
 * Renders nothing until the project has at least one dimension.
 */
export function StepGalleryTags({ candidate }: { candidate: CandidateFrame }) {
  const { scheme, hasDimensions, openTagPopover } = useCoding();
  const called = useStepNumbers()(candidate);
  if (!hasDimensions) return null;

  const groups = groupStepTags(scheme, candidate.tags);
  const hasTags = groups.length > 0;

  return (
    <div className="candidate-field-group candidate-gallery-tags-group">
      <div className="candidate-gallery-tags-head">
        <span>tags</span>
        <button
          aria-haspopup="dialog"
          aria-label={`edit tags for ${called.name}`}
          className="inline-link-button"
          data-tag-trigger=""
          onClick={(event) => openTagPopover([candidate.id], event.currentTarget)}
          title="edit tags (t)"
          type="button"
        >
          {hasTags ? 'edit' : 'add'}
        </button>
      </div>
      <div className="candidate-gallery-tags-box">
        {hasTags ? (
          <StepTagChips groups={groups} />
        ) : (
          <button
            className="candidate-gallery-tags-empty"
            onClick={(event) => openTagPopover([candidate.id], event.currentTarget)}
            type="button"
          >
            no tags yet
          </button>
        )}
      </div>
    </div>
  );
}
