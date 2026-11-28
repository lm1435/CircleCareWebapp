import { useMemo, type ReactElement } from 'react';
import { encodeQr } from '@/lib/qr';

/**
 * A QR code drawn locally as SVG (lib/qr.ts; no third-party service ever sees the link). Black on white with the
 * 4-module quiet zone the format requires, whatever the theme: a code must keep its contrast in dark mode.
 */
export function QrCode({ value, label, size = 160 }: { value: string; label: string; size?: number }): ReactElement | null {
  const matrix = useMemo(() => {
    try {
      return encodeQr(value);
    } catch {
      return null;
    }
  }, [value]);
  if (!matrix) return null;
  const quiet = 4;
  const n = matrix.length;
  let d = '';
  matrix.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    })
  );
  return (
    <svg
      role="img"
      aria-label={label}
      data-testid="app-qr"
      viewBox={`0 0 ${n + quiet * 2} ${n + quiet * 2}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className="shrink-0 rounded-lg"
    >
      <rect width="100%" height="100%" fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}
