import { partOrientations, sheetPadding } from './sheet.mjs';

/**
 * @typedef {{id: string, width: number, height: number}} Part
 * @typedef {{top?: number, right?: number, bottom?: number, left?: number}} Margins
 * @typedef {{width: number, height: number, gap: number, rotationStep: number, margins?: Margins}} Settings
 */

function separated(a, b, gap) {
  return a.x + a.width + gap <= b.x || b.x + b.width + gap <= a.x ||
    a.y + a.height + gap <= b.y || b.y + b.height + gap <= a.y;
}

function fits(placement, settings, padding) {
  return placement.x >= 0 && placement.y >= 0 &&
    placement.x + placement.width + padding.width <= settings.width &&
    placement.y + placement.height + padding.height <= settings.height;
}

function firstPosition(sheet, rotations, settings, padding) {
  const xs = new Set([0]);
  const ys = new Set([0]);
  for (const placed of sheet) {
    xs.add(placed.x + placed.width + settings.gap);
    ys.add(placed.y + placed.height + settings.gap);
  }
  const columns = [...xs].sort((a, b) => a - b);
  const rows = [...ys].sort((a, b) => a - b);
  let best;
  for (const rotation of rotations) {
    for (const y of rows) {
      if (y + rotation.height + padding.height > settings.height || (best && y + rotation.height > best.y + best.height)) break;
      let found = false;
      for (const x of columns) {
        if (x + rotation.width + padding.width > settings.width) break;
        const candidate = { ...rotation, x, y };
        if (!sheet.every(placed => separated(placed, candidate, settings.gap))) continue;
        if (!best || y + rotation.height < best.y + best.height ||
            (y + rotation.height === best.y + best.height && x < best.x)) {
          best = candidate;
        }
        found = true;
        break;
      }
      if (found) break;
    }
  }
  return best;
}

/** @param {Part[]} parts @param {Settings} settings @param {(done: number, total: number) => void} [progress] */
export function nest(parts, settings, progress) {
  const { width, height, gap, rotationStep } = settings;
  if (![width, height].every(value => Number.isFinite(value) && value > 0) ||
      !Number.isFinite(gap) || gap < 0 || ![0, 45, 90].includes(rotationStep)) {
    throw new Error('Enter positive sheet dimensions and a nonnegative gap.');
  }
  const { top = 0, right = 0, bottom = 0, left = 0 } = settings.margins ?? {};
  if (![top, right, bottom, left].every(value => Number.isFinite(value) && value >= 0)) {
    throw new Error('Enter nonnegative sheet margins.');
  }
  const padding = sheetPadding({ top, right, bottom, left });
  if (padding.width >= width || padding.height >= height) {
    throw new Error('Sheet margins must leave room for parts.');
  }
  if (!parts.length || parts.some(part => ![part.width, part.height].every(value => Number.isFinite(value) && value > 0)) ||
      new Set(parts.map(part => part.id)).size !== parts.length) {
    throw new Error('The input must contain parts with unique IDs and positive dimensions.');
  }
  const sorted = [...parts].sort((a, b) => b.width * b.height - a.width * a.height);
  const sheets = [];
  for (const [index, part] of sorted.entries()) {
    const rotations = partOrientations(part, settings);
    if (!rotations.length) {
      throw new Error(`Part ${part.id} is too large for the sheet at the allowed rotations.`);
    }
    let placed = false;
    for (const sheet of sheets) {
      const position = firstPosition(sheet, rotations, settings, padding);
      if (position) {
        sheet.push(position);
        placed = true;
        break;
      }
    }
    if (!placed) sheets.push([firstPosition([], rotations, settings, padding)]);
    progress?.(index + 1, sorted.length);
  }
  const seen = new Set();
  for (const sheet of sheets) {
    sheet.forEach((part, index) => {
      if (seen.has(part.id) || !fits(part, settings, padding) ||
          sheet.slice(0, index).some(other => !separated(part, other, gap))) {
        throw new Error('The computed layout failed validation.');
      }
      seen.add(part.id);
    });
  }
  if (seen.size !== parts.length) throw new Error('The computed layout is missing parts.');
  return sheets.map(sheet => sheet.map(part => ({ ...part, x: part.x + left, y: part.y + top })));
}
