import { cellCount, gridSize } from '../core/raster.mjs';
import { partOrientations } from '../core/sheet.mjs';
import { rasterSvg } from './svg.mjs?v=2';

const maxRasterSide = 4096;
const maxRasterPixels = 4_000_000;
const maxRunPixels = 180_000_000;
const maxRunSegments = 2_000_000;

function chooseSamples(cols, rows) {
  const samples = Math.min(3, Math.floor(maxRasterSide / Math.max(cols, rows)),
    Math.floor(Math.sqrt(maxRasterPixels / (cols * rows))));
  if (samples < 1) throw new Error('A part mask is too large. Increase the raster cell size.');
  return samples;
}

function collectRuns(context, cols, rows, samples) {
  const pixelWidth = cols * samples;
  const pixels = context.getImageData(0, 0, pixelWidth, rows * samples).data;
  const runs = [];
  for (let row = 0; row < rows; row++) {
    let start = -1;
    for (let col = 0; col < cols; col++) {
      let occupied = false;
      for (let dy = 0; dy < samples && !occupied; dy++) {
        const offset = ((row * samples + dy) * pixelWidth + col * samples) * 4 + 3;
        for (let dx = 0; dx < samples; dx++) {
          if (!pixels[offset + dx * 4]) continue;
          occupied = true;
          break;
        }
      }
      if (occupied && start < 0) start = col;
      if (!occupied && start >= 0) {
        runs.push(row, start, col);
        start = -1;
      }
    }
    if (start >= 0) runs.push(row, start, cols);
  }
  return new Int32Array(runs);
}

export async function prepareRasterParts(parts, settings, options, signal, progress) {
  const hybrid = options.method === 'hybrid';
  gridSize(settings, options.evaluationStep);
  if (hybrid) gridSize(settings, options.placementStep);
  const prepared = [...parts].map(([id, part]) => {
    const { width, height } = part;
    const variants = partOrientations({ id, width, height }, settings, hybrid);
    if (!variants.length) throw new Error(`${part.label} is too large for the sheet at the allowed rotations.`);
    return { id, width, height, variants };
  });

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('This browser cannot prepare raster masks.');
  const transfers = [];
  const total = prepared.reduce((count, part) => count + part.variants.length, 0);
  let processed = 0;
  let rasterPixels = 0;
  let runSegments = 0;

  async function render(part, variant, step) {
    signal.throwIfAborted();
    const cols = cellCount(variant.width, step);
    const rows = cellCount(variant.height, step);
    const samples = chooseSamples(cols, rows);
    rasterPixels += cols * rows * samples * samples;
    if (rasterPixels > maxRunPixels) {
      throw new Error('This layout needs too many raster pixels. Increase the cell sizes or use fewer rotation angles.');
    }
    canvas.width = cols * samples;
    canvas.height = rows * samples;
    const source = rasterSvg(part, variant, cols, rows, step, samples);
    const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      signal.throwIfAborted();
      context.drawImage(image, 0, 0);
      const runs = collectRuns(context, cols, rows, samples);
      runSegments += runs.length / 3;
      if (runSegments > maxRunSegments) {
        throw new Error('The masks are too detailed. Increase the cell sizes or use fewer rotation angles.');
      }
      transfers.push(runs.buffer);
      return { cols, rows, runs };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  progress(0, total);
  for (const part of prepared) {
    const source = parts.get(part.id);
    for (const variant of part.variants) {
      signal.throwIfAborted();
      try {
        variant.qualityMask = await render(source, variant, options.evaluationStep);
        if (hybrid) {
          variant.mask = options.placementStep === options.evaluationStep ? variant.qualityMask :
            await render(source, variant, options.placementStep);
        }
      } catch (error) {
        if (signal.aborted) throw error;
        throw new Error(`${source.label} — ${error.message}`);
      }
      progress(++processed, total);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  return { parts: prepared, transfers };
}
