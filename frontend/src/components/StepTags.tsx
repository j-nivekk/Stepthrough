import { Fragment } from 'react';

import {
  dimensionTooltip,
  groupStepTags,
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
              <span className="sr-only">: </span>
            </span>
            {tags.map((tag, index) => (
              <span className="step-tag-item" key={tag.id}>
                <span className="step-tag-value" title={tagTooltip(dimension, tag)}>
                  {tag.name}
                </span>
                {index < tags.length - 1 ? (
                  <>
                    <span>,</span>
                    <span className="sr-only"> </span>
                  </>
                ) : null}
              </span>
            ))}
          </span>
        );
      })}
    </>
  );
}

/**
 * Quiet inline "tags" trigger shown beside the step type when the project has dimensions and
 * the step has no tags yet. Keeps cards and rows compact without an extra empty tag line.
 */
export function StepEmptyTagTrigger({ candidate }: { candidate: CandidateFrame }) {
  const { scheme, hasDimensions, openTagPopover } = useCoding();
  const called = useStepNumbers()(candidate);
  if (!hasDimensions) return null;
  if (groupStepTags(scheme, candidate.tags).length > 0) return null;

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <button
      aria-haspopup="dialog"
      aria-label={`add tags to ${called.name}`}
      className="inline-link-button step-tag-trigger"
      data-tag-trigger=""
      onClick={(event) => {
        stop(event);
        openTagPopover([candidate.id], event.currentTarget);
      }}
      onPointerDown={stop}
      title="add tags (t)"
      type="button"
    >
      tags
    </button>
  );
}

/**
 * Tag chips and "+" trigger on a step card or list row. Renders nothing until the step has tags
 * (tagless steps use StepEmptyTagTrigger on the type line instead).
 */
export function StepCardTags({ candidate }: { candidate: CandidateFrame }) {
  const { scheme, hasDimensions, openTagPopover } = useCoding();
  const called = useStepNumbers()(candidate);
  if (!hasDimensions) return null;

  const groups = groupStepTags(scheme, candidate.tags);
  if (groups.length === 0) return null;

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <div className="step-card-tags" onClick={stop} onPointerDown={stop}>
      <StepTagChips groups={groups} />
      <button
        aria-haspopup="dialog"
        aria-label={`edit tags for ${called.name}`}
        className="inline-link-button step-tag-trigger is-compact"
        data-tag-trigger=""
        onClick={(event) => {
          stop(event);
          openTagPopover([candidate.id], event.currentTarget);
        }}
        title="edit tags (t)"
        type="button"
      >
        +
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
