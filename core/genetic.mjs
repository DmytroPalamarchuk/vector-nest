import { compareQuality } from './quality.mjs';

function randomFromSeed(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(order, random) {
  const result = [...order];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function crossover(first, second, random) {
  const start = Math.floor(random() * first.length);
  const length = Math.max(1, Math.floor(first.length / 2));
  const slice = first.slice(start, start + length);
  const used = new Set(slice);
  const remainder = second.filter(index => !used.has(index));
  return [...remainder.slice(0, start), ...slice, ...remainder.slice(start)];
}

function mutate(order, random) {
  if (order.length < 2) return order;
  const i = Math.floor(random() * order.length);
  const skip = Math.floor(random() * (order.length - 1));
  const j = skip >= i ? skip + 1 : skip;
  [order[i], order[j]] = [order[j], order[i]];
  return order;
}

function cluster(order, areas, tolerance) {
  const sorted = [...order].sort((a, b) => areas[a] - areas[b]);
  const groups = [];
  let start = 0;
  for (let index = 1; index < sorted.length; index++) {
    if (areas[sorted[index]] - areas[sorted[index - 1]] <= tolerance) continue;
    groups.push(sorted.slice(start, index));
    start = index;
  }
  groups.push(sorted.slice(start));
  return groups.reverse().flat();
}

export function optimizeOrder(parts, decode, evaluate, { population, generations, seed, clustering }, progress, onEvaluation) {
  if (!parts.length || !Number.isInteger(population) || population < 1 || population > 100 ||
      !Number.isInteger(generations) || generations < 1 || generations > 200 ||
      !Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
    throw new Error('Choose a valid population, generation count and seed.');
  }

  const random = randomFromSeed(seed);
  const areas = parts.map(part => part.width * part.height);
  const initial = areas.map((_, index) => index).sort((a, b) => areas[b] - areas[a]);
  const tolerance = Math.floor((areas[initial[0]] - areas[initial.at(-1)]) * 0.05);
  const initialCount = parts.length === 1 ? 1 : population;
  const generationCount = initialCount === 1 ? 1 : generations;
  const eliteCount = Math.max(1, Math.floor(population * 0.2));
  const selectedCount = Math.floor(population * 0.1);
  const offspringCount = Math.floor(population * 0.2);
  const total = initialCount + (generationCount - 1) * (population - eliteCount - selectedCount);
  let completed = 0;
  const cache = new Map();
  const score = order => {
    const key = order.join(',');
    let result = cache.get(key);
    if (!result) {
      const sheets = decode(order);
      result = { order, sheets, quality: evaluate(sheets) };
      if (cache.size >= 256) cache.delete(cache.keys().next().value);
      cache.set(key, result);
    }
    onEvaluation?.(++completed, total);
    return result;
  };

  let generation = [score(initial)];
  for (let i = 1; i < initialCount; i++) generation.push(score(shuffled(initial, random)));
  let best = generation[0];
  for (let number = 1; number <= generationCount; number++) {
    generation.sort((a, b) => compareQuality(a.quality, b.quality));
    const improved = number === 1 || compareQuality(generation[0].quality, best.quality) < 0;
    if (improved) best = generation[0];
    progress(number, improved ? best : null, generationCount);
    if (number === generationCount) break;

    const elite = generation.slice(0, eliteCount);
    const retained = shuffled(generation.slice(eliteCount), random).slice(0, selectedCount);
    const parents = [...elite, ...retained];
    generation = [...parents];
    const child = () => crossover(
      parents[Math.floor(random() * parents.length)].order,
      parents[Math.floor(random() * parents.length)].order,
      random,
    );
    for (let i = 0; i < offspringCount; i++) generation.push(score(child()));
    for (let i = 0; i < offspringCount; i++) {
      const order = child();
      generation.push(score(clustering ? cluster(order, areas, tolerance) : order));
    }
    for (let i = 0; i < offspringCount; i++) generation.push(score(mutate(child(), random)));
    while (generation.length < population) generation.push(score(shuffled(best.order, random)));
  }
  return best;
}
