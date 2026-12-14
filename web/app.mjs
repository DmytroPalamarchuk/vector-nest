import { compareQuality } from '../core/quality.mjs';
import { growSheetToFit, sheetPadding, sheetRequirements } from '../core/sheet.mjs';
import { openCanvasStorage, readCanvas, writeCanvas } from './canvas-storage.mjs';
import { pickImport } from './import-picker.mjs?v=2';
import { describeGeometry, describeSizeRange } from './part-meta.mjs?v=5';
import { prepareRasterParts } from './rasterize.mjs?v=2';
import { importPart, prepareSvg, restorePartNode, serializePart, sheetSvg, thumbnail } from './svg.mjs?v=2';

const byId = id => document.getElementById(id);
const filesInput = byId('files');
const partsList = byId('parts');
const clearCanvas = byId('clear-canvas');
const previousSheet = byId('previous-sheet');
const nextSheet = byId('next-sheet');
const sheetNumber = byId('sheet-number');
const preview = byId('preview');
const download = byId('download');
const run = byId('run');
const retry = byId('retry-layout');
const stop = byId('stop');
const arrangeProgress = byId('arrange-progress');
const arrangeEta = byId('arrange-eta');
const status = byId('status');
const quality = byId('quality');
const resultSeed = byId('result-seed');
const form = byId('settings');
const settingsFields = form.querySelectorAll('input, select');
const widthInput = byId('width');
const heightInput = byId('height');
const rotationInput = byId('rotation');
const algorithmInput = byId('algorithm');
const customRotation = byId('custom-rotation');
const debugSettings = byId('debug-settings');
const hybridSettings = byId('hybrid-settings');
const seedInput = byId('seed');
const debugMode = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) &&
  new URLSearchParams(location.search).get('debug') === '1';
const marginInputs = ['top', 'right', 'bottom', 'left'].map(side => [side, byId(`margin-${side}`)]);
const sheetNote = byId('sheet-note');
const parts = new Map();
const maxParts = 150;
let partSequence = 0;
let sourceSequence = 0;
let layout;
let previewUrl;
let arrangement;
let lastSearchSeed;
let importController;
let sheetIndex = 0;
let canvasStorage;

function svgUrl(svg) {
  return URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
}

function showError(id, message = '') {
  byId(id).textContent = message;
}

function saveCanvas() {
  if (!canvasStorage) return;
  const settings = Object.fromEntries(Array.from(settingsFields, field =>
    [field.id, field.type === 'checkbox' ? field.checked : field.value]));
  const savedParts = Array.from(parts, ([id, { node, thumbnailUrl, ...part }]) => [id, part]);
  writeCanvas(canvasStorage, { parts: savedParts, settings, layout, sheetIndex, lastSearchSeed }).then(
    () => showError('storage-error'),
    () => showError('storage-error', 'This browser could not save the latest canvas changes.'),
  );
}

async function initializeCanvas() {
  const workspace = document.querySelector('.workspace');
  workspace.inert = true;
  try {
    canvasStorage = await openCanvasStorage();
    const saved = await readCanvas(canvasStorage);
    if (!saved) {
      loadExample(true);
      return;
    }
    const restoredParts = await Promise.all(saved.parts.map(async ([id, part]) =>
      [id, { ...part, node: await restorePartNode(part.svg) }]));
    for (const field of settingsFields) {
      const value = saved.settings[field.id];
      if (field.type === 'checkbox' && typeof value === 'boolean') field.checked = value;
      if (field.type !== 'checkbox' && typeof value === 'string') field.value = value;
    }
    syncAlgorithmFields();
    const rows = document.createDocumentFragment();
    for (const [id, part] of restoredParts) {
      part.thumbnailUrl = svgUrl(thumbnail(part));
      parts.set(id, part);
      partSequence = Math.max(partSequence, Number(id));
      sourceSequence = Math.max(sourceSequence, part.sourceId);
      rows.append(partRow(part, part.thumbnailUrl));
    }
    partsList.append(rows);
    showSourceSummary();
    layout = saved.layout;
    sheetIndex = saved.sheetIndex;
    lastSearchSeed = saved.lastSearchSeed;
    validateSheetDimensions();
    showSheet();
  } catch {
    showError('storage-error', 'This browser could not restore the last canvas.');
  } finally {
    workspace.inert = false;
  }
}

function setControls() {
  clearCanvas.disabled = !parts.size && !importController;
  run.disabled = Boolean(importController) || !parts.size || Boolean(arrangement) ||
    Array.from(form.elements).some(input => input.willValidate && !input.validity.valid);
  retry.hidden = layout?.seed === undefined;
  retry.disabled = run.disabled;
  stop.hidden = !arrangement;
}

function syncAlgorithmFields() {
  const hybrid = algorithmInput.value === 'hybrid';
  hybridSettings.hidden = !hybrid;
  hybridSettings.disabled = !hybrid;
  byId('custom-rotation-option').hidden = !hybrid;
  byId('custom-rotation-option').disabled = !hybrid;
  if (!hybrid && rotationInput.value === 'custom') rotationInput.value = '90';
  const custom = hybrid && rotationInput.value === 'custom';
  byId('custom-rotation-field').hidden = !custom;
  customRotation.disabled = !custom;
}

function debugNumber(id) {
  const input = byId(id);
  return debugMode ? input.valueAsNumber : Number(input.defaultValue);
}

function randomSeed(...excluded) {
  const value = new Uint32Array(1);
  do {
    crypto.getRandomValues(value);
  } while (excluded.includes(value[0]));
  return value[0];
}

function sheetSettings() {
  return {
    width: widthInput.valueAsNumber,
    height: heightInput.valueAsNumber,
    rotationStep: rotationInput.value === 'custom' ? customRotation.valueAsNumber : Number(rotationInput.value),
    margins: Object.fromEntries(marginInputs.map(([side, input]) => [side, input.valueAsNumber])),
  };
}

function roundUpDimension(value) {
  return Math.max(value, Math.ceil(value * 100) / 100);
}

function dimensionInRange(input) {
  const value = input.valueAsNumber;
  return value >= Number(input.min) && value <= Number(input.max);
}

function setDimensionError(input, message) {
  const hint = byId(`${input.id}-error`);
  input.setCustomValidity(message);
  if (message) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  hint.textContent = message;
  hint.hidden = !message;
}

function validateSheetDimensions(editedField) {
  const settings = sheetSettings();
  for (const [, input] of marginInputs) {
    setDimensionError(input, dimensionInRange(input) ? '' : 'Enter a margin from 0 to 1,000,000.');
  }
  let widthError = dimensionInRange(widthInput) ? '' : 'Enter a width from 0.01 to 1,000,000.';
  let heightError = dimensionInRange(heightInput) ? '' : 'Enter a height from 0.01 to 1,000,000.';
  const canCheckFit = !widthError && !heightError && customRotation.validity.valid &&
    marginInputs.every(([, input]) => dimensionInRange(input));
  if (canCheckFit && parts.size) {
    const required = sheetRequirements(parts.values(), settings);
    const smallWidth = settings.width < required.width;
    const smallHeight = settings.height < required.height;
    const hasAlternative = required.eitherAxis && smallWidth && smallHeight;
    const preferred = editedField === widthInput || editedField === heightInput ? editedField :
      required.width / settings.width <= required.height / settings.height ? widthInput : heightInput;
    if (smallWidth && (!hasAlternative || preferred === widthInput)) {
      widthError = required.width > Number(widthInput.max) ? 'No supported width fits at this height.' :
        `Width must be at least ${roundUpDimension(required.width)}.`;
    }
    if (smallHeight && (!hasAlternative || preferred === heightInput)) {
      heightError = required.height > Number(heightInput.max) ? 'No supported height fits at this width.' :
        `Height must be at least ${roundUpDimension(required.height)}.`;
    }
  }
  if (canCheckFit && !parts.size) {
    const padding = sheetPadding(settings.margins);
    if (settings.width <= padding.width) widthError = 'Width must exceed the left and right margins.';
    if (settings.height <= padding.height) heightError = 'Height must exceed the top and bottom margins.';
  }
  setDimensionError(widthInput, widthError);
  setDimensionError(heightInput, heightError);
  setControls();
}

function showSheetNote(message = '') {
  sheetNote.textContent = message;
  sheetNote.hidden = !message;
}

function resizeSheetAfterImport(jobs) {
  let largest;
  for (const { source: { viewBox } } of jobs) {
    if (viewBox && (!largest || viewBox.width * viewBox.height > largest.width * largest.height)) {
      largest = viewBox;
    }
  }
  const canFitParts = customRotation.validity.valid && marginInputs.every(([, input]) => dimensionInRange(input));
  if (!canFitParts && !largest) {
    showSheetNote();
    validateSheetDimensions();
    return;
  }
  const settings = sheetSettings();
  const currentWidth = dimensionInRange(widthInput) ? settings.width : Number(widthInput.defaultValue);
  const currentHeight = dimensionInRange(heightInput) ? settings.height : Number(heightInput.defaultValue);
  const limits = { width: Number(widthInput.max), height: Number(heightInput.max) };
  const startingSize = {
    ...settings,
    width: Math.max(currentWidth, Math.min(largest?.width ?? 0, limits.width)),
    height: Math.max(currentHeight, Math.min(largest?.height ?? 0, limits.height)),
  };
  const fitted = canFitParts ? growSheetToFit(parts.values(), startingSize, limits) : null;
  const size = fitted ?? startingSize;
  widthInput.value = size.width > startingSize.width ? roundUpDimension(size.width) : size.width;
  heightInput.value = size.height > startingSize.height ? roundUpDimension(size.height) : size.height;
  const enlarged = Number(widthInput.value) > currentWidth || Number(heightInput.value) > currentHeight;
  const message = enlarged ? `Sheet enlarged to ${widthInput.value} × ${heightInput.value} SVG units.` : '';
  showSheetNote(canFitParts && !fitted ? 'Some parts exceed the supported sheet size with these margins.' : message);
  validateSheetDimensions();
}

function stopArrangement() {
  const previous = arrangement;
  arrangement = undefined;
  clearInterval(previous?.etaTimer);
  previous?.controller.abort();
  previous?.worker?.terminate();
  setControls();
}

function showArrangeProgress(message, percent) {
  arrangeProgress.hidden = false;
  byId('arrange-message').textContent = message;
  byId('arrange-meter').value = percent;
  byId('arrange-percent').textContent = `${Math.floor(percent)}%`;
}

function showArrangeEta(message = '') {
  arrangeEta.textContent = message;
  arrangeEta.hidden = !message;
}

function refreshEta(task) {
  if (task.finalizing) {
    showArrangeEta('Finishing…');
    return;
  }
  if (task.estimatedEnd === undefined) {
    showArrangeEta('Estimating time…');
    return;
  }
  const remaining = Math.ceil((task.estimatedEnd - performance.now()) / 1000);
  if (remaining <= 0) {
    showArrangeEta('Updating time estimate…');
    return;
  }
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  const duration = minutes ? `${minutes} min${seconds ? ` ${seconds} s` : ''}` : `${seconds} s`;
  showArrangeEta(`About ${duration} remaining`);
}

function showSheet() {
  URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  const shown = Boolean(layout);
  preview.hidden = !shown;
  quality.hidden = !shown;
  resultSeed.hidden = !debugMode || layout?.seed === undefined;
  byId('empty').hidden = shown;
  download.hidden = !shown;
  previousSheet.disabled = !shown || sheetIndex === 0;
  nextSheet.disabled = !shown || sheetIndex >= layout.sheets.length - 1;
  sheetNumber.textContent = shown ? `Sheet ${sheetIndex + 1} of ${layout.sheets.length}` : 'No sheets';
  if (!shown) {
    preview.removeAttribute('src');
    download.removeAttribute('href');
    byId('size').textContent = 'Arrange your parts to preview a sheet.';
    status.textContent = '';
    return;
  }
  const index = sheetIndex;
  const sheet = layout.sheets[index];
  const { width, height } = layout.settings;
  previewUrl = svgUrl(sheetSvg(sheet, parts, layout.settings, layout.seed));
  preview.src = previewUrl;
  preview.style.aspectRatio = String(width / height);
  preview.style.width = `min(100%, 680px, ${63 * width / height}vh)`;
  preview.alt = `Sheet ${index + 1} with ${sheet.length} SVG parts`;
  download.href = previewUrl;
  download.download = `vector-nest-sheet-${index + 1}.svg`;
  byId('size').textContent = `${width} × ${height} SVG units`;
  status.textContent = `${layout.stopped ? 'Stopped · ' : ''}${parts.size} parts · ${quantity(layout.sheets.length, 'sheet')} · ${sheet.length} on this sheet`;
  const { occupancy, lastHeight } = layout.quality;
  quality.textContent = `${(100 * occupancy).toFixed(1)}% average occupancy · ${lastHeight.toFixed(2)} units used on the last sheet`;
  resultSeed.textContent = resultSeed.hidden ? '' : `Layout seed: ${layout.seed}`;
}

function resetLayout() {
  arrangeProgress.hidden = true;
  layout = undefined;
  lastSearchSeed = undefined;
  sheetIndex = 0;
  stopArrangement();
  showSheet();
}

function resetCanvas() {
  importController?.abort();
  importController = undefined;
  byId('import-progress').hidden = true;
  for (const part of parts.values()) URL.revokeObjectURL(part.thumbnailUrl);
  parts.clear();
  partsList.replaceChildren();
  showSourceSummary();
  showError('import-error');
  showError('layout-error');
  showSheetNote();
  resetLayout();
  validateSheetDimensions();
  byId('import-status').textContent = 'Canvas cleared.';
  saveCanvas();
}

function quantity(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function showSourceSummary() {
  const imported = [...parts.values()];
  const sourceNames = new Map(imported.map(part => [part.sourceId, part.fileName]));
  const summary = sourceNames.size === 1 ? sourceNames.values().next().value : quantity(sourceNames.size, 'SVG file');
  byId('source-summary').hidden = !imported.length;
  byId('source').textContent = imported.length ? `${summary} · ${quantity(imported.length, 'part')}` : '';
  byId('part-size-range').textContent = imported.length ? describeSizeRange(imported) : '';
}

function partRow(part, url) {
  const row = document.createElement('li');
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.src = url;
  const details = document.createElement('div');
  details.className = 'part-details';
  const name = document.createElement('span');
  name.className = 'part-name';
  name.textContent = part.label;
  name.title = part.label === part.fileName ? part.label : `${part.label} · ${part.fileName}`;
  const meta = document.createElement('span');
  meta.className = 'part-meta';
  meta.textContent = describeGeometry(part, part.contours);
  if (part.images) meta.textContent += ` · ${quantity(part.images, 'embedded image')}`;
  details.append(name, meta);
  row.append(image, details);
  return row;
}

function showProgress(value, message) {
  byId('import-meter').value = value;
  byId('import-percent').textContent = `${Math.floor(value)}%`;
  byId('import-message').textContent = message;
}

function createCheckpoint(signal) {
  let deadline = performance.now() + 8;
  return (force = false) => {
    signal.throwIfAborted();
    if (!force && performance.now() < deadline) return;
    return new Promise(resolve => setTimeout(resolve, 0)).then(() => {
      signal.throwIfAborted();
      deadline = performance.now() + 8;
    });
  };
}

async function withFileName(name, action) {
  try {
    return await action();
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error(`${name} — ${error.message}`);
  }
}

async function runImport(getFiles, { example = false, initial = false } = {}) {
  importController?.abort();
  const controller = new AbortController();
  importController = controller;
  const { signal } = controller;
  const checkpoint = createCheckpoint(signal);
  const pending = [];
  setControls();
  showError('import-error');
  byId('import-progress').hidden = false;
  byId('import-status').textContent = 'Preparing SVG files.';
  showProgress(0, 'Preparing import…');
  let committed = false;
  try {
    await checkpoint(true);
    const files = await getFiles(signal);
    signal.throwIfAborted();
    const sources = await readSources(files, signal, checkpoint);
    const documents = [];
    for (const [index, source] of sources.entries()) {
      const message = `Analyzing SVG ${index + 1} of ${sources.length}…`;
      const report = fraction => showProgress(35 + 40 * (index + fraction) / sources.length, message);
      report(0);
      await checkpoint(true);
      const preview = await withFileName(source.name, () => importPart(source, null, checkpoint, report, true));
      signal.throwIfAborted();
      const groups = preview.tree.children.filter(entry => entry.bounds?.width > 0 && entry.bounds?.height > 0);
      const initial = example && source.grouped && groups.length ? groups : [preview.tree];
      documents.push({ source, preview, initial });
    }
    byId('import-progress').hidden = true;
    const jobs = initial && !parts.size ?
      documents.flatMap(({ source, initial }) => initial.map(entry => ({ source, entry }))) :
      await pickImport(documents, parts.size, maxParts, signal);
    signal.throwIfAborted();
    if (!jobs) {
      byId('import-status').textContent = '';
      return;
    }
    if (jobs.length + parts.size > maxParts) {
      throw new Error(`A parts list can contain up to ${maxParts} parts.`);
    }
    byId('import-progress').hidden = false;
    byId('import-status').textContent = 'Importing selected parts.';
    const previews = new Map(documents.map(({ source, preview }) => [source, preview]));
    const rows = document.createDocumentFragment();
    for (const [index, { source, entry }] of jobs.entries()) {
      const message = `Importing part ${index + 1} of ${jobs.length}…`;
      const report = fraction => showProgress(75 + 25 * (index + fraction) / jobs.length, message);
      report(0);
      const pause = checkpoint(index === 0);
      if (pause) await pause;
      const preview = previews.get(source);
      const imported = entry === preview.tree ? preview :
        await withFileName(source.name, () => importPart(source, entry, checkpoint, report));
      signal.throwIfAborted();
      const { node, x, y, width, height, contours, images, label } = imported;
      const thumbnailUrl = svgUrl(thumbnail(imported));
      const part = { node, x, y, width, height, contours, images, label, thumbnailUrl,
        svg: serializePart(node), fileName: source.name, sourceId: source.id };
      pending.push(part);
      rows.append(partRow(part, thumbnailUrl));
    }
    resetLayout();
    showError('layout-error');
    for (const part of pending) parts.set(String(++partSequence), part);
    partsList.append(rows);
    committed = true;
    resizeSheetAfterImport(initial ? [] : jobs);
    showProgress(100, 'Import complete');
    showSourceSummary();
    byId('import-status').textContent = `Imported ${quantity(pending.length, 'part')}.`;
    saveCanvas();
  } catch (error) {
    if (!signal.aborted) {
      byId('import-status').textContent = '';
      showError('import-error', error.message);
    }
  } finally {
    if (!committed) for (const part of pending) URL.revokeObjectURL(part.thumbnailUrl);
    if (importController === controller) {
      importController = undefined;
      byId('import-progress').hidden = true;
      setControls();
      if (example && initial && committed) form.requestSubmit();
    }
  }
}

async function readText(blob, onProgress, signal) {
  const decoder = new TextDecoder();
  const chunks = [];
  const chunkSize = 256 * 1024;
  for (let offset = 0; offset < blob.size; offset += chunkSize) {
    const end = Math.min(blob.size, offset + chunkSize);
    const buffer = await blob.slice(offset, end).arrayBuffer();
    signal.throwIfAborted();
    chunks.push(decoder.decode(buffer, { stream: true }));
    onProgress(end);
  }
  chunks.push(decoder.decode());
  return chunks.join('');
}

async function readSources(files, signal, checkpoint) {
  const totalBytes = files.reduce((total, { blob }) => total + blob.size, 0);
  if (files.length > maxParts || totalBytes > 20 * 1024 * 1024) {
    throw new Error(`Import up to ${maxParts} files totaling 20 MB at a time.`);
  }
  const documents = [];
  let completedBytes = 0;
  for (const [index, file] of files.entries()) {
    const message = `Reading file ${index + 1} of ${files.length}…`;
    const progressForBytes = loaded => totalBytes ? 35 * (completedBytes + loaded) / totalBytes : 0;
    showProgress(progressForBytes(0), message);
    const text = await withFileName(file.name, () => readText(file.blob, loaded => {
      showProgress(progressForBytes(loaded), message);
    }, signal));
    showProgress(progressForBytes(file.blob.size), `Opening SVG ${index + 1} of ${files.length}…`);
    await checkpoint(true);
    const source = await withFileName(file.name, () => prepareSvg(text, file.name, checkpoint));
    source.id = ++sourceSequence;
    documents.push(source);
    completedBytes += file.blob.size;
  }
  signal.throwIfAborted();
  return documents;
}

function readFiles(files) {
  if (!files.length) return;
  const selection = [...files].map(file => ({ name: file.name, blob: file }));
  runImport(() => selection);
}

function loadExample(initial = false) {
  runImport(async signal => {
    const response = await fetch(new URL('../benchmarks/workshop.svg', import.meta.url), { signal });
    if (!response.ok) throw new Error('The example SVG could not be loaded.');
    return [{ name: 'workshop.svg', blob: await response.blob() }];
  }, { example: true, initial });
}

function acceptLayout(task, result, stopped = false) {
  if (layout && compareQuality(result.quality, layout.quality) >= 0) return false;
  layout = { ...result, settings: task.settings, seed: task.seed, stopped };
  sheetIndex = Math.min(sheetIndex, layout.sheets.length - 1);
  showSheet();
  return true;
}

async function arrange(tryAnother = false) {
  if (!tryAnother) resetLayout();
  showError('layout-error');
  const settings = {
    ...sheetSettings(),
    gap: byId('gap').valueAsNumber,
  };
  const options = {
    method: algorithmInput.value,
    evaluationStep: debugNumber('evaluation-step'),
    placementStep: debugNumber('placement-step'),
    population: debugNumber('population'),
    generations: debugNumber('generations'),
    seed: tryAnother ? randomSeed(layout.seed, lastSearchSeed) : debugNumber('seed'),
    clustering: debugMode ? byId('clustering').checked : byId('clustering').defaultChecked,
  };
  const seed = options.method === 'hybrid' ? options.seed : undefined;
  lastSearchSeed = seed;
  const task = { controller: new AbortController(), settings, seed, percent: 0, message: 'Preparing raster masks…' };
  arrangement = task;
  setControls();
  showArrangeProgress(task.message, task.percent);
  refreshEta(task);
  const fail = message => {
    if (arrangement !== task) return;
    stopArrangement();
    showArrangeProgress('Arrangement failed', task.percent);
    showArrangeEta();
    showError('layout-error', message.replace(/^Part (\d+)/, (match, id) => parts.get(id)?.label ?? match));
  };

  try {
    const input = await prepareRasterParts(parts, settings, options, task.controller.signal, (done, total) => {
      if (arrangement !== task) return;
      task.percent = 25 * done / total;
      showArrangeProgress(`Preparing raster masks ${done} of ${total}`, task.percent);
    });
    if (arrangement !== task) return;
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
    task.worker = worker;
    task.message = tryAnother ? 'Searching for another layout…' :
      options.method === 'hybrid' ? 'Searching layouts…' : 'Arranging parts…';
    showArrangeProgress(task.message, task.percent);
    task.etaTimer = setInterval(() => refreshEta(task), 1000);
    worker.onmessage = ({ data }) => {
      if (arrangement !== task) return;
      if (data.error) {
        fail(data.error);
      } else if (data.progress) {
        const { completed, total, elapsed } = data.progress;
        task.percent = Math.min(99, 25 + 75 * completed / total);
        task.finalizing = completed === total;
        if (!task.finalizing && completed >= 2 && elapsed >= 250) {
          task.estimatedEnd = performance.now() + elapsed * (total - completed) / completed;
        }
        showArrangeProgress(task.message, task.percent);
        refreshEta(task);
      } else if (data.generation) {
        if (data.best) task.best = data.best;
        task.message = `Generation ${data.generation} of ${data.generations}`;
        showArrangeProgress(task.message, task.percent);
      } else {
        const accepted = acceptLayout(task, data);
        stopArrangement();
        const message = !tryAnother ? 'Arrangement complete' :
          accepted ? 'Better layout found' : 'Kept the previous layout';
        showArrangeProgress(message, 100);
        showArrangeEta();
        saveCanvas();
      }
    };
    worker.onerror = () => fail('The layout worker failed to start or finish.');
    worker.postMessage({ parts: input.parts, settings, options }, input.transfers);
  } catch (error) {
    fail(error.message);
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  if (!run.disabled) arrange();
});
retry.addEventListener('click', () => {
  if (!retry.hidden && !retry.disabled) arrange(true);
});
byId('generate-seed').addEventListener('click', () => {
  seedInput.value = randomSeed(seedInput.valueAsNumber);
  setControls();
  saveCanvas();
});

form.addEventListener('input', ({ target }) => {
  if (target === seedInput) {
    setControls();
    saveCanvas();
    return;
  }
  if (layout || arrangement) resetLayout();
  showError('layout-error');
  if (target === algorithmInput || target === rotationInput) syncAlgorithmFields();
  const margin = marginInputs.find(([, input]) => input === target);
  if (target === widthInput || target === heightInput || target === rotationInput ||
      target === algorithmInput || target === customRotation || margin) {
    showSheetNote();
    const editedField = margin ? (['left', 'right'].includes(margin[0]) ? widthInput : heightInput) : target;
    validateSheetDimensions(editedField);
  } else {
    setControls();
  }
  saveCanvas();
});
stop.addEventListener('click', () => {
  const task = arrangement;
  if (!task) return;
  const accepted = task.best && acceptLayout(task, task.best, true);
  stopArrangement();
  showArrangeProgress(!accepted && layout ? 'Stopped · kept the previous layout' : 'Arrangement stopped', task.percent);
  showArrangeEta();
  if (!layout) status.textContent = 'Layout stopped.';
  saveCanvas();
});
previousSheet.addEventListener('click', () => {
  sheetIndex--;
  showSheet();
  saveCanvas();
});
nextSheet.addEventListener('click', () => {
  sheetIndex++;
  showSheet();
  saveCanvas();
});
filesInput.addEventListener('change', () => {
  readFiles(filesInput.files);
  filesInput.value = '';
});
byId('example').addEventListener('click', () => loadExample());
clearCanvas.addEventListener('click', resetCanvas);
const drop = byId('drop');
drop.addEventListener('dragover', event => {
  event.preventDefault();
  drop.classList.add('drag');
});
drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
drop.addEventListener('drop', event => {
  event.preventDefault();
  drop.classList.remove('drag');
  readFiles(event.dataTransfer.files);
});
debugSettings.hidden = !debugMode;
debugSettings.disabled = !debugMode;
syncAlgorithmFields();
initializeCanvas();
