import type { ProjectRole } from '../types';

export interface SharedMarkProps {
  /** 'owner' fills the front figure; 'editor' and 'viewer' leave both outlined. */
  role: ProjectRole;
  /** 'list' is 15 by 12 px for the projects list; 'bar' is 14 by 11 px for the top menu bar. */
  size?: 'list' | 'bar';
  className?: string;
}

const DIMENSIONS = {
  list: { width: 15, height: 12 },
  bar: { width: 14, height: 11 },
} as const;

/** Quiet two-person sign for a shared project: the front figure is filled for an owner and outlined otherwise. */
export function SharedMark({ role, size = 'list', className }: SharedMarkProps) {
  const { width, height } = DIMENSIONS[size];
  const owned = role === 'owner';

  return (
    <svg
      aria-hidden="true"
      className={className ? `shared-mark ${className}` : 'shared-mark'}
      fill="none"
      height={height}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.2"
      viewBox="0 0 15 12"
      width={width}
    >
      {/* Back figure, partially behind the front one. */}
      <path d="M 9.3 1.96 A 1.75 1.75 0 1 1 9.3 5.24" />
      <path d="M 10.2 7.45 C 12.2 7.65 13.6 8.75 13.6 10.8" />
      {owned ? (
        <>
          <circle cx="5.5" cy="3.35" fill="currentColor" r="2.35" stroke="none" />
          <path
            d="M 1.15 10.8 C 1.15 8.15 2.95 6.9 5.5 6.9 C 8.05 6.9 9.85 8.15 9.85 10.8 Q 9.85 11.4 9.25 11.4 H 1.75 Q 1.15 11.4 1.15 10.8 Z"
            fill="currentColor"
            stroke="none"
          />
        </>
      ) : (
        <>
          <circle cx="5.5" cy="3.35" r="1.95" />
          <path d="M 1.45 10.8 C 1.45 8.4 3.15 7.45 5.5 7.45 C 7.85 7.45 9.55 8.4 9.55 10.8" />
        </>
      )}
    </svg>
  );
}
