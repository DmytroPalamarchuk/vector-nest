import { optimizeOrder } from '../core/genetic.mjs';
import { nest } from '../core/nest.mjs';
import { createQualityEvaluator } from '../core/quality.mjs';
import { createRasterDecoder } from '../core/raster.mjs';

self.onmessage = ({ data: { parts, settings, options } }) => {
  const start = performance.now();
  let lastReport = -Infinity;
  const report = (completed, total) => {
    const now = performance.now();
    if (now - lastReport < 80 && completed !== total) return;
    lastReport = now;
    self.postMessage({ progress: { completed, total, elapsed: now - start } });
  };
  try {
    const evaluate = createQualityEvaluator(parts, settings, options.evaluationStep);
    if (options.method === 'quick') {
      const sheets = nest(parts, settings, report);
      self.postMessage({ sheets, quality: evaluate(sheets) });
      return;
    }
    const decode = createRasterDecoder(parts, settings, options.placementStep);
    const best = optimizeOrder(parts, decode, evaluate, options, (generation, improvement, generations) => {
      self.postMessage({
        generation, generations,
        best: improvement && { sheets: improvement.sheets, quality: improvement.quality },
      });
    }, report);
    self.postMessage({ sheets: best.sheets, quality: best.quality });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
