const locale = document.documentElement.lang;
const formatSize = new Intl.NumberFormat(locale, { maximumSignificantDigits: 6 });
const rangePrecision = {
  maximumFractionDigits: 2,
  maximumSignificantDigits: 2,
  roundingPriority: 'morePrecision',
};
const formatMinimum = new Intl.NumberFormat(locale, { ...rangePrecision, roundingMode: 'floor' });
const formatMaximum = new Intl.NumberFormat(locale, { ...rangePrecision, roundingMode: 'ceil' });

export function describeSizeRange(parts) {
  const sizes = parts.flatMap(({ width, height }) => [width, height]);
  const min = formatMinimum.format(Math.min(...sizes));
  const max = formatMaximum.format(Math.max(...sizes));
  return `Size ${min === max ? min : `${min}–${max}`} SVG units`;
}

export function describeGeometry(bounds, contours) {
  const dimensions = bounds
    ? `${formatSize.format(bounds.width)} × ${formatSize.format(bounds.height)} units`
    : 'No measurable bounds';
  return `${dimensions} · ${contours} ${contours === 1 ? 'contour' : 'contours'}`;
}
