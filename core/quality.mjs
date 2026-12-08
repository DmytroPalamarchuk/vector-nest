import { gridSize } from './raster.mjs';

export function createQualityEvaluator(parts, settings, step) {
  const { cols, rows } = gridSize(settings, step);
  const { left = 0, top = 0 } = settings.margins ?? {};
  const masks = new Map(parts.map(part => [part.id, new Map(
    part.variants.map(variant => [variant.angle, variant.qualityMask]),
  )]));
  const occupied = new Uint8Array(cols * rows);

  return sheets => {
    let average = 0;
    let lastHeight = 0;
    for (const sheet of sheets) {
      occupied.fill(0);
      let filled = 0;
      let lastRow = 0;
      lastHeight = 0;
      for (const part of sheet) {
        const mask = masks.get(part.id)?.get(part.angle);
        if (!mask) throw new Error(`Part ${part.id} has no quality mask for its rotation.`);
        const { runs } = mask;
        const x = Math.max(0, Math.min(cols - mask.cols, Math.round((part.x - left) / step)));
        const y = Math.max(0, Math.min(rows - mask.rows, Math.round((part.y - top) / step)));
        lastHeight = Math.max(lastHeight, part.y - top + part.height);
        for (let i = 0; i < runs.length; i += 3) {
          const row = y + runs[i];
          const from = Math.max(0, x + runs[i + 1]);
          const to = Math.min(cols, x + runs[i + 2]);
          if (row < 0 || row >= rows || from >= to) continue;
          const offset = row * cols;
          for (let col = from; col < to; col++) {
            if (occupied[offset + col]) continue;
            occupied[offset + col] = 1;
            filled++;
          }
          lastRow = Math.max(lastRow, row + 1);
        }
      }
      average += lastRow ? filled / (cols * lastRow) : 0;
    }
    return { sheetCount: sheets.length, lastHeight, occupancy: sheets.length ? average / sheets.length : 0 };
  };
}

export function compareQuality(a, b) {
  return a.sheetCount - b.sheetCount || a.lastHeight - b.lastHeight || b.occupancy - a.occupancy;
}
