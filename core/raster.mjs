import { sheetPadding } from './sheet.mjs';

const maxGridCells = 2_000_000;

export function cellCount(size, step) {
  const cells = size / step;
  return Math.ceil(cells - Number.EPSILON * Math.max(1, cells) * 4) || 1;
}

export function gridSize(settings, step) {
  const padding = sheetPadding(settings.margins);
  const width = settings.width - padding.width;
  const height = settings.height - padding.height;
  const cols = cellCount(width, step);
  const rows = cellCount(height, step);
  if (![width, height, step].every(Number.isFinite) || step <= 0 || !Number.isSafeInteger(cols * rows) ||
      width <= 0 || height <= 0 || cols < 1 || rows < 1 || cols * rows > maxGridCells) {
    throw new Error('The raster grid is too large or invalid. Increase the cell size or check the sheet margins.');
  }
  return { cols, rows, width, height, words: Math.ceil(cols / 32) };
}

function rangeMask(word, from, to) {
  const start = Math.max(from - word * 32, 0);
  const end = Math.min(to - word * 32, 32);
  return (-1 << start) & (-1 >>> (32 - end));
}

function collisionSkip(board, words, runs, x, y) {
  for (let i = 0; i < runs.length; i += 3) {
    const row = (y + runs[i]) * words;
    const from = x + runs[i + 1];
    const to = x + runs[i + 2];
    for (let word = from >>> 5; word <= (to - 1) >>> 5; word++) {
      const hits = board[row + word] & rangeMask(word, from, to);
      if (hits) {
        const hitX = word * 32 + 31 - Math.clz32(hits & -hits);
        // The same run still covers this cell until its left edge passes the hit.
        return hitX - from + 1;
      }
    }
  }
  return 0;
}

function reserve(board, grid, runs, x, y, gap) {
  for (let i = 0; i < runs.length; i += 3) {
    const firstRow = Math.max(y + runs[i] - gap, 0);
    const lastRow = Math.min(y + runs[i] + gap, grid.rows - 1);
    const from = Math.max(x + runs[i + 1] - gap, 0);
    const to = Math.min(x + runs[i + 2] + gap, grid.cols);
    const firstWord = from >>> 5;
    const lastWord = (to - 1) >>> 5;
    for (let row = firstRow; row <= lastRow; row++) {
      for (let word = firstWord; word <= lastWord; word++) {
        board[row * grid.words + word] |= rangeMask(word, from, to);
      }
    }
  }
}

function solidRuns(cols, rows) {
  const runs = new Int32Array(rows * 3);
  for (let row = 0; row < rows; row++) {
    runs[row * 3] = row;
    runs[row * 3 + 2] = cols;
  }
  return runs;
}

function firstPosition(board, variants, grid) {
  let best;
  for (const variant of variants) {
    for (let y = 0; y <= variant.lastY; y++) {
      if (best && y + variant.mask.rows >= best.y + best.variant.mask.rows) break;
      let x = 0;
      while (x <= variant.lastX) {
        const skip = collisionSkip(board, grid.words, variant.runs, x, y);
        if (skip) {
          x += skip;
          continue;
        }
        best = { x, y, variant };
        break;
      }
      if (x <= variant.lastX) break;
    }
  }
  return best;
}

export function createRasterDecoder(parts, settings, step) {
  const grid = gridSize(settings, step);
  if (!Number.isFinite(settings.gap) || settings.gap < 0) throw new Error('Enter a nonnegative gap.');
  const { left = 0, top = 0 } = settings.margins ?? {};
  const padding = sheetPadding(settings.margins);
  const gap = Math.min(Math.ceil(settings.gap / step), Math.max(grid.cols, grid.rows));
  // Use the same physical-edge check as Quick. The last grid cell may be partial.
  const limit = (side, extent, pad, cells, maskCells) => {
    let index = Math.min(Math.floor((side - (extent + pad)) / step + 1e-9), cells - maskCells);
    while (index >= 0 && index * step + extent + pad > side) index--;
    return index;
  };
  const candidates = parts.map(part => {
    const variants = part.variants.map(variant => ({
      ...variant,
      runs: variant.mask.runs.length ? variant.mask.runs : solidRuns(variant.mask.cols, variant.mask.rows),
      lastX: limit(settings.width, variant.width, padding.width, grid.cols, variant.mask.cols),
      lastY: limit(settings.height, variant.height, padding.height, grid.rows, variant.mask.rows),
    })).filter(variant => variant.lastX >= 0 && variant.lastY >= 0);
    if (!variants.length) throw new Error(`Part ${part.id} is too large for the sheet at the allowed rotations.`);
    return variants;
  });

  return order => {
    const boards = [];
    for (const index of order) {
      const variants = candidates[index];
      let board;
      let selection;
      for (const candidate of boards) {
        selection = firstPosition(candidate.blocked, variants, grid);
        if (selection) {
          board = candidate;
          break;
        }
      }
      if (!board) {
        board = { blocked: new Uint32Array(grid.rows * grid.words), placements: [] };
        boards.push(board);
        selection = firstPosition(board.blocked, variants, grid);
      }
      if (!selection) throw new Error(`Part ${parts[index].id} cannot be placed on an empty raster sheet.`);
      const { x, y, variant } = selection;
      reserve(board.blocked, grid, variant.runs, x, y, gap);
      const { id, angle, minX, minY, width, height } = variant;
      board.placements.push({ id, angle, minX, minY, width, height, x: left + x * step, y: top + y * step });
    }
    return boards.map(board => board.placements);
  };
}
