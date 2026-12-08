export function orientations(part, step, fullTurn = false) {
  if (step !== 0 && (!Number.isFinite(step) || step < 1 || step > 360)) {
    throw new Error('Use no rotation or a rotation step from 1 to 360 degrees.');
  }
  const rotations = [];
  const limit = step ? (fullTurn ? 360 : 180) : 1;
  for (let index = 0; index * (step || 1) < limit; index++) {
    const angle = index * (step || 1);
    const radians = angle * Math.PI / 180;
    const cosine = angle % 90 === 0 ? [1, 0, -1, 0][angle / 90] : Math.cos(radians);
    const sine = angle % 90 === 0 ? [0, 1, 0, -1][angle / 90] : Math.sin(radians);
    const dx = part.width * cosine;
    const dy = part.width * sine;
    const ex = -part.height * sine;
    const ey = part.height * cosine;
    rotations.push({
      id: part.id, angle, minX: Math.min(0, dx) + Math.min(0, ex),
      minY: Math.min(0, dy) + Math.min(0, ey),
      width: Math.abs(dx) + Math.abs(ex), height: Math.abs(dy) + Math.abs(ey),
    });
  }
  return rotations;
}

export function sheetPadding({ top = 0, right = 0, bottom = 0, left = 0 } = {}) {
  return { width: left + right, height: top + bottom };
}

export function withinSheet(part, { width, height }) {
  return part.width <= width && part.height <= height;
}

export function partOrientations(part, settings, fullTurn = false) {
  const padding = sheetPadding(settings.margins);
  return orientations(part, settings.rotationStep, fullTurn).filter(rotation =>
    withinSheet({ width: rotation.width + padding.width, height: rotation.height + padding.height }, settings));
}

function sheetVariants(parts, { rotationStep, margins }) {
  const padding = sheetPadding(margins);
  return Array.from(parts, part => orientations(part, rotationStep, true).map(rotation => ({
    width: rotation.width + padding.width,
    height: rotation.height + padding.height,
  })));
}

function requiredDimension(variants, axis, otherAxis, limit) {
  let required = 0;
  for (const rotations of variants) {
    let smallest = Infinity;
    for (const rotation of rotations) {
      if (rotation[otherAxis] <= limit) smallest = Math.min(smallest, rotation[axis]);
    }
    required = Math.max(required, smallest);
  }
  return required;
}

export function sheetRequirements(parts, settings) {
  const { width, height } = settings;
  const variants = sheetVariants(parts, settings);
  const widthAtHeight = requiredDimension(variants, 'width', 'height', height);
  const heightAtWidth = requiredDimension(variants, 'height', 'width', width);
  return {
    width: Number.isFinite(widthAtHeight) ? widthAtHeight :
      requiredDimension(variants, 'width', 'height', Infinity),
    height: Number.isFinite(heightAtWidth) ? heightAtWidth :
      requiredDimension(variants, 'height', 'width', Infinity),
    eitherAxis: Number.isFinite(widthAtHeight) && Number.isFinite(heightAtWidth),
  };
}

export function growSheetToFit(parts, settings, limits) {
  const { width, height } = settings;
  const variants = sheetVariants(parts, settings);
  if (variants.every(rotations => rotations.some(part => withinSheet(part, { width, height })))) {
    return { width, height };
  }
  // Sweep widths once, updating each part's shortest fitting orientation as it becomes available.
  const events = [];
  for (const [index, rotations] of variants.entries()) {
    for (const rotation of rotations) {
      if (withinSheet(rotation, limits)) events.push({ ...rotation, index });
    }
  }
  events.sort((a, b) => a.width - b.width);
  const heights = variants.map(() => Infinity);
  let best;
  let cursor = 0;
  let candidateWidth = width;
  while (candidateWidth <= limits.width) {
    while (cursor < events.length && events[cursor].width <= candidateWidth) {
      const event = events[cursor++];
      heights[event.index] = Math.min(heights[event.index], event.height);
    }
    const candidateHeight = heights.reduce((required, value) => Math.max(required, value), height);
    const area = candidateWidth * candidateHeight;
    if (candidateHeight <= limits.height && (!best || area < best.area)) {
      best = { width: candidateWidth, height: candidateHeight, area };
    }
    if (cursor === events.length) break;
    candidateWidth = events[cursor].width;
  }
  return best && { width: best.width, height: best.height };
}
