import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { nest } from '../core/nest.mjs';

const parts = JSON.parse(readFileSync(new URL('./workshop.json', import.meta.url), 'utf8'));
const settings = { width: 360, height: 220, gap: 8, rotationStep: 90 };
const started = performance.now();
const sheets = nest(parts, settings);
const elapsedMs = performance.now() - started;
const usedHeight = Math.max(...sheets.at(-1).map(part => part.y + part.height));
console.log(JSON.stringify({
  example: 'workshop.svg',
  settings,
  parts: parts.length,
  sheets: sheets.length,
  finalSheetUsedHeight: usedHeight,
  elapsedMs,
  placements: sheets.map(sheet => sheet.map(({ id, angle, x, y }) => ({ id, angle, x, y }))),
}, null, 2));
