import { stepTagsInOrder, tagTooltip } from '../lib/coding';
import type { CandidateFrame } from '../types';
import { useCoding } from './CodingProvider';
import { useStepNumbers } from './StepNumbers';

/**
 * Quiet tag chips and a trigger on a step card. Renders nothing at all until the project has at
 * least one dimension, so cards stay identical for researchers who do not use a coding scheme.
 */
export function StepCardTags({ candidate }: { candidate: CandidateFrame }) {
  const { scheme, hasDimensions, openTagPopover } = useCoding();
  const called = useStepNumbers()(candidate);
  if (!hasDimensions) return null;

  const tags = stepTagsInOrder(scheme, candidate.tags);
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <div className={`step-card-tags ${tags.length ? 'has-tags' : 'is-empty'}`} onClick={stop} onPointerDown={stop}>
      {tags.map(({ dimension, tag }) => (
        <span className="step-tag-chip" key={tag.id} title={tagTooltip(dimension, tag)}>
          {tag.name}
        </span>
      ))}
      <button
        aria-haspopup="dialog"
        aria-label={tags.length ? `edit tags for ${called.name}` : `add tags to ${called.name}`}
        className={`inline-link-button step-tag-trigger ${tags.length ? 'is-compact' : ''}`}
        data-tag-trigger=""
        onClick={(event) => {
          stop(event);
          openTagPopover([candidate.id], event.currentTarget);
        }}
        title={tags.length ? 'edit tags (t)' : 'add tags (t)'}
        type="button"
      >
        {tags.length ? '+' : 'tags'}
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

  const tags = stepTagsInOrder(scheme, candidate.tags);
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  const summary = tags.length ? tags.map(({ tag }) => tag.name).join(', ') : 'none';

  return (
    <div className="step-row-tags" onClick={stop} onPointerDown={stop}>
      <button
        aria-haspopup="dialog"
        aria-label={`tags for ${called.name}: ${summary}`}
        className={`inline-link-button screen-choice-trigger step-row-tags-trigger ${tags.length ? 'chosen has-tags' : ''}`}
        data-tag-trigger=""
        onClick={(event) => {
          stop(event);
          openTagPopover([candidate.id], event.currentTarget);
        }}
        title={tags.length ? `tags: ${summary} (t)` : 'add tags (t)'}
        type="button"
      >
        <span className="screen-choice-prefix">tags:</span>
        {tags.length > 0 ? (
          <span className="step-row-tag-chips">
            {tags.map(({ dimension, tag }) => (
              <span className="step-tag-chip" key={tag.id} title={tagTooltip(dimension, tag)}>
                {tag.name}
              </span>
            ))}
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

  const tags = stepTagsInOrder(scheme, candidate.tags);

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
          {tags.length ? 'edit' : 'add'}
        </button>
      </div>
      <div className="candidate-gallery-tags-box">
        {tags.length > 0 ? (
          tags.map(({ dimension, tag }) => (
            <span className="step-tag-chip" key={tag.id} title={tagTooltip(dimension, tag)}>
              {tag.name}
            </span>
          ))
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
