import { AreaEditor } from '../../../components/AreaEditor';
import type { AreaEditorCopy, FixedArea } from '../../../components/AreaEditor';
import { sanitizeIgnoreRegion, STABLE_MAX_IGNORE_REGIONS } from '../../../lib/stableSettings';
import type { IgnoreRegion } from '../../../types';

export interface IgnoreAreaEditorProps {
  videoUrl: string | null;
  width: number;
  height: number;
  durationMs: number;
  regions: IgnoreRegion[];
  statusBarShare: number;
  onChange: (regions: IgnoreRegion[]) => void;
}

const IGNORE_COPY: AreaEditorCopy = {
  title: 'ignore areas',
  noun: 'ignored area',
  draw: 'drag on the frame to add an area to ignore',
  empty: 'drag on the frame to ignore an area, such as a live clock or an embedded video',
  count: (count) => `${count} area${count === 1 ? '' : 's'} ignored`,
};

/** Draw boxes on a frame of the recording; the stable engine ignores any change inside them. */
export function IgnoreAreaEditor({
  videoUrl,
  width,
  height,
  durationMs,
  regions,
  statusBarShare,
  onChange,
}: IgnoreAreaEditorProps) {
  const fixedAreas: FixedArea[] =
    statusBarShare > 0 ? [{ area: { x: 0, y: 0, width: 1, height: statusBarShare }, label: 'status bar' }] : [];
  return (
    <AreaEditor
      areas={regions}
      copy={IGNORE_COPY}
      durationMs={durationMs}
      fixedAreas={fixedAreas}
      height={height}
      maxAreas={STABLE_MAX_IGNORE_REGIONS}
      onChange={(areas) =>
        onChange(areas.map((area) => sanitizeIgnoreRegion(area)).filter((area): area is IgnoreRegion => area !== null))
      }
      videoUrl={videoUrl}
      width={width}
    />
  );
}
