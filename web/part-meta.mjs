const formatSize = new Intl.NumberFormat(document.documentElement.lang, { maximumSignificantDigits: 6 });

export function describeGeometry(bounds, contours) {
  const dimensions = bounds
    ? `${formatSize.format(bounds.width)} × ${formatSize.format(bounds.height)} units`
    : 'No measurable bounds';
  return `${dimensions} · ${contours} ${contours === 1 ? 'contour' : 'contours'}`;
}
