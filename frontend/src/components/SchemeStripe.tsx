import { createContext, useContext, useId, useMemo, type CSSProperties, type ReactNode } from 'react';

import { schemePalette, stripeBars, stripeHues, type SchemePalette } from '../lib/schemeStripe';

const PaletteContext = createContext<SchemePalette | undefined>(undefined);

/** Settles one colour per dimension name for the project's schemes (see lib/schemeStripe.ts), for the stripes inside. */
export function SchemePaletteProvider({
  schemes,
  children,
}: {
  /** Each scheme's dimension names, the schemes in order. */
  schemes: readonly (readonly string[])[];
  children: ReactNode;
}) {
  const key = JSON.stringify(schemes);
  const palette = useMemo(() => schemePalette(JSON.parse(key) as string[][]), [key]);
  return <PaletteContext.Provider value={palette}>{children}</PaletteContext.Provider>;
}

export interface SchemeStripeProps {
  /** The names of the scheme's dimensions, in order: they give the colours. */
  names: readonly string[];
  /** How many tags each dimension has, in order (`tagCountsOf`, or a summary's `tag_counts`). */
  tagCounts: readonly number[];
  width?: number;
  height?: number;
  className?: string;
  /** Read out for the stripe; without it the stripe is decoration and screen readers skip it. */
  label?: string;
}

/** A scheme's stripe (see lib/schemeStripe.ts); a scheme without dimensions shows an empty outline. */
export function SchemeStripe({ names, tagCounts, width = 48, height = 8, className, label }: SchemeStripeProps) {
  const clipId = useId();
  const palette = useContext(PaletteContext);
  const shape = JSON.stringify([names, tagCounts]);
  const bars = useMemo(() => {
    const [dimensionNames, counts] = JSON.parse(shape) as [string[], number[]];
    return stripeBars(stripeHues(dimensionNames, palette), counts, width, width >= 64 ? 2 : 1);
  }, [palette, shape, width]);
  const radius = Math.min(3, height / 2);
  return (
    <svg
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={['scheme-stripe', bars.length ? '' : 'is-empty', className ?? ''].filter(Boolean).join(' ')}
      focusable="false"
      height={height}
      role={label ? 'img' : undefined}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
    >
      {bars.length ? (
        <>
          <clipPath id={clipId}>
            <rect height={height} rx={radius} width={width} />
          </clipPath>
          <g clipPath={`url(#${clipId})`}>
            {bars.map((bar) => (
              <rect
                className={bar.tag < 0 ? 'scheme-stripe-bar is-hollow' : 'scheme-stripe-bar'}
                height={height}
                key={`${bar.dimension}-${bar.tag}`}
                style={{ '--h': bar.hue.toFixed(1), '--k': bar.shade.toFixed(3) } as CSSProperties}
                width={bar.width + 0.02}
                x={bar.x}
              />
            ))}
          </g>
        </>
      ) : (
        <rect className="scheme-stripe-outline" height={height - 1} rx={radius} width={width - 1} x={0.5} y={0.5} />
      )}
    </svg>
  );
}
