import assert from 'node:assert/strict';
import test from 'node:test';
import { optimizeOrder } from '../core/genetic.mjs';
import { nest } from '../core/nest.mjs';
import { compareQuality, createQualityEvaluator } from '../core/quality.mjs';
import { createRasterDecoder } from '../core/raster.mjs';
import { growSheetToFit, partOrientations, sheetRequirements } from '../core/sheet.mjs';

function solidMask(cols, rows) {
  return {
    cols, rows,
    runs: Int32Array.from(Array.from({ length: rows }, (_, row) => [row, 0, cols]).flat()),
  };
}

function piece(id, mask) {
  const { cols: width, rows: height } = mask;
  const geometry = { id, width, height };
  const [rotation] = partOrientations(geometry, { width, height, rotationStep: 0 });
  return { ...geometry, variants: [{ ...rotation, mask, qualityMask: mask }] };
}

const baseSheet = { width: 6, height: 6, gap: 0, rotationStep: 0 };
const corner = {
  cols: 6, rows: 6,
  runs: Int32Array.from([0, 0, 6, 1, 0, 6, 2, 0, 2, 3, 0, 2, 4, 0, 2, 5, 0, 2]),
};

test('raster uses a recess that Quick reserves as part of a rectangle', () => {
  const parts = [piece('corner', corner), piece('square', solidMask(3, 3))];
  const quick = nest(parts, baseSheet);
  const hybrid = createRasterDecoder(parts, baseSheet, 1)([0, 1]);
  assert.equal(quick.length, 2);
  assert.deepEqual(hybrid[0].map(({ x, y }) => [x, y]), [[0, 0], [2, 2]]);
  const evaluate = createQualityEvaluator(parts, baseSheet, 1);
  assert.equal(evaluate(hybrid).occupancy, 29 / 36);
  assert.ok(compareQuality(evaluate(hybrid), evaluate(quick)) < 0);
});

test('collision checks cross bitset words and honor gap and asymmetric margins', () => {
  const settings = { ...baseSheet, width: 75, height: 17, gap: 2, margins: { left: 3, right: 4, top: 2, bottom: 5 } };
  const parts = [piece('a', solidMask(33, 10)), piece('b', solidMask(33, 10))];
  const decode = createRasterDecoder(parts, settings, 1);
  const [sheet] = decode([0, 1]);
  assert.deepEqual(sheet.map(({ x, y }) => [x, y]), [[3, 2], [38, 2]]);
  assert.equal(sheet.at(-1).x + sheet.at(-1).width, settings.width - settings.margins.right);
  assert.throws(() => createRasterDecoder(parts, settings, 0), /invalid/);
  assert.throws(() => createRasterDecoder(parts, { ...settings, width: 30 }, 1), /too large/);
});

test('empty silhouette is conservatively reserved during placement', () => {
  const parts = [piece('empty', { cols: 6, rows: 6, runs: new Int32Array() }),
    piece('solid', solidMask(1, 1))];
  const decode = createRasterDecoder(parts, baseSheet, 1);
  assert.equal(decode([0, 1]).length, 2);
  assert.equal(createQualityEvaluator(parts, baseSheet, 1)(decode([0])).occupancy, 0);
});

test('raster considers the opposite orientations of asymmetric parts', () => {
  const angles = partOrientations({ id: 'corner', width: 6, height: 4 },
    { ...baseSheet, rotationStep: 90 }, true);
  assert.deepEqual(angles.map(({ angle, minX, minY }) => [angle, minX, minY]),
    [[0, 0, 0], [90, -4, 0], [180, -6, -4], [270, 0, -6]]);
});

test('sheet sizing checks the full turn for rotation steps that do not divide 180 degrees', () => {
  const settings = { ...baseSheet, width: 88, height: 52, rotationStep: 70 };
  const part = { id: 'long', width: 100, height: 1 };
  assert.deepEqual(partOrientations(part, settings, true).map(({ angle }) => angle), [210]);
  assert.deepEqual(growSheetToFit([part], settings, { width: 1000, height: 1000 }), { width: 88, height: 52 });
  const need = sheetRequirements([part], settings);
  assert.ok(need.width <= settings.width && need.height <= settings.height);
});

test('a compound outline leaves its hole available on the raster grid', () => {
  const ring = { cols: 6, rows: 6, runs: Int32Array.from([
    0, 0, 6, 1, 0, 1, 1, 5, 6, 2, 0, 1, 2, 5, 6, 3, 0, 1, 3, 5, 6, 4, 0, 1, 4, 5, 6, 5, 0, 6,
  ]) };
  const parts = [piece('ring', ring), piece('inside', solidMask(2, 2))];
  assert.equal(createRasterDecoder(parts, baseSheet, 1)([0, 1])[0][1].x, 1);
  const [[, inside]] = createRasterDecoder(parts, { ...baseSheet, gap: 1 }, 1)([0, 1]);
  assert.deepEqual([inside.x, inside.y], [2, 2]);
});

test('a seed repeats the search and every candidate remains a permutation', () => {
  const parts = [piece('corner', corner), piece('square', solidMask(3, 3)), piece('spare', solidMask(3, 2))];
  const decode = createRasterDecoder(parts, baseSheet, 1);
  const evaluate = createQualityEvaluator(parts, baseSheet, 1);
  const options = { population: 10, generations: 6, seed: 42, clustering: true };
  const run = () => optimizeOrder(parts, order => {
    assert.deepEqual([...order].sort((a, b) => a - b), [0, 1, 2]);
    return decode(order);
  }, evaluate, options, () => {});
  assert.deepEqual(run(), run());
  const tiny = optimizeOrder(parts, decode, evaluate, { ...options, population: 1 }, () => {});
  assert.ok(compareQuality(run().quality, tiny.quality) <= 0);
  assert.equal(optimizeOrder(parts.slice(0, 1), order => decode(order), evaluate, options, () => {}).order.length, 1);
});

test('sheet count outranks old average occupancy', () => {
  const single = { sheetCount: 1, lastHeight: 6, occupancy: 2 / 3 };
  const double = { sheetCount: 2, lastHeight: 2, occupancy: 1 };
  assert.ok(compareQuality(single, double) < 0);
});

test('hybrid progress counts the planned candidates, including cached orders', () => {
  const parts = [piece('a', solidMask(2, 2)), piece('b', solidMask(2, 2))];
  const decode = createRasterDecoder(parts, baseSheet, 1);
  const evaluate = createQualityEvaluator(parts, baseSheet, 1);
  const options = { population: 10, generations: 3, seed: 42, clustering: true };
  const reports = [];
  optimizeOrder(parts, decode, evaluate, options, () => {}, (done, total) => reports.push([done, total]));
  assert.deepEqual(reports, Array.from({ length: 24 }, (_, index) => [index + 1, 24]));

  const solo = [];
  optimizeOrder(parts.slice(0, 1), decode, evaluate, options, () => {}, (...report) => solo.push(report));
  assert.deepEqual(solo, [[1, 1]]);
});
