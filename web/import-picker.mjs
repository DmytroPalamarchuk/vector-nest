import { describeGeometry } from './part-meta.mjs';
import { thumbnail } from './svg.mjs';

const pageSize = 80;
const elementTypes = {
  g: 'Group',
  svg: 'Nested SVG',
  path: 'Path',
  rect: 'Rectangle',
  circle: 'Circle',
  ellipse: 'Ellipse',
  polygon: 'Polygon',
  polyline: 'Polyline',
  line: 'Line',
  image: 'Embedded image',
};

function isInside(entry, ancestor) {
  for (let current = entry; current; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

function selectable(entry) {
  return entry.bounds?.width > 0 && entry.bounds?.height > 0;
}

export function pickImport(documents, existingCount, maxParts, signal) {
  const byId = id => document.getElementById(id);
  const dialog = byId('import-dialog');
  const files = byId('picker-files');
  const content = byId('picker-content');
  const tree = byId('picker-tree');
  const frames = byId('picker-frames');
  const image = byId('picker-image');
  const confirm = byId('picker-confirm');
  const error = byId('picker-error');
  const action = byId('picker-action');
  const append = action.querySelector('[value="append"]');
  const listeners = new AbortController();
  const choices = documents.map(({ preview, initial }) => ({
    selected: new Set(initial ?? [preview.tree]),
    scope: preview.tree,
    pages: new Map(),
  }));
  let activeIndex = 0;
  let previewUrl;
  let rows = new Map();
  let result;
  let nextDescriptionId = 0;

  const selection = () => choices[activeIndex];
  const replacing = () => Boolean(existingCount) && !append.checked;
  const selectedEntries = () => choices.flatMap(({ selected }, index) =>
    Array.from(selected, entry => ({ source: documents[index].source, entry })));

  function update() {
    const count = choices.reduce((total, choice) => total + choice.selected.size, 0);
    const total = count + (replacing() ? 0 : existingCount);
    const atLimit = total > maxParts;
    confirm.disabled = !count || atLimit;
    const verb = replacing() ? 'Replace with' : existingCount ? 'Add' : 'Import';
    confirm.textContent = `${verb} ${count} ${count === 1 ? 'part' : 'parts'}`;
    error.textContent = atLimit ? `A parts list can contain up to ${maxParts} parts.` : '';
    for (const [index, { chip, countLabel }] of fileChips.entries()) {
      const selectedCount = choices[index].selected.size;
      const active = index === activeIndex;
      countLabel.textContent = `(${selectedCount})`;
      chip.setAttribute('aria-label', `${documents[index].source.name}, ${selectedCount} selected ${selectedCount === 1 ? 'part' : 'parts'}`);
      chip.setAttribute('aria-selected', String(active));
      chip.tabIndex = active ? 0 : -1;
    }
    content.setAttribute('aria-labelledby', fileChips[activeIndex].chip.id);
    const { selected } = selection();
    for (const [entry, checkbox] of rows) {
      checkbox.checked = selected.has(entry);
      checkbox.indeterminate = !checkbox.checked && Array.from(selected).some(item => isInside(item, entry));
    }
    drawFrames();
  }

  function clearOverlapping(selected, entry) {
    for (const current of selected) {
      if (isInside(entry, current) || isInside(current, entry)) selected.delete(current);
    }
  }

  function toggle(entry) {
    const { selected } = selection();
    if (!selected.delete(entry)) {
      clearOverlapping(selected, entry);
      selected.add(entry);
    }
    update();
  }

  function drawFrames() {
    const { scope, selected, pages } = selection();
    const bounds = documents[activeIndex].preview;
    const visible = scope.children.slice(0, pages.get(scope) ?? pageSize);
    const targets = [scope, ...visible].filter(selectable);
    targets.sort((a, b) => b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height);
    const targetSet = new Set(targets);
    const fragment = document.createDocumentFragment();
    for (const entry of [...selected].filter(entry => !targetSet.has(entry)).concat(targets)) {
      const { x, y, width, height } = entry.bounds;
      const frame = document.createElement('button');
      frame.type = 'button';
      frame.tabIndex = -1;
      frame.className = 'pick-frame';
      frame.title = entry.label;
      frame.classList.toggle('is-selected', selected.has(entry));
      frame.classList.toggle('is-mark', !targetSet.has(entry));
      frame.style.left = `${100 * (x - bounds.x) / bounds.width}%`;
      frame.style.top = `${100 * (y - bounds.y) / bounds.height}%`;
      frame.style.width = `${100 * width / bounds.width}%`;
      frame.style.height = `${100 * height / bounds.height}%`;
      frame.addEventListener('pointerdown', event => event.preventDefault());
      frame.addEventListener('dblclick', () => toggle(entry));
      fragment.append(frame);
    }
    frames.replaceChildren(fragment);
  }

  function treeRow(entry) {
    const item = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'pick-row';
    const label = document.createElement('label');
    const details = document.createElement('span');
    details.className = 'pick-label';
    const name = document.createElement('span');
    name.className = 'pick-name';
    const hint = document.createElement('span');
    hint.className = 'pick-type';
    hint.id = `pick-type-${++nextDescriptionId}`;
    const type = entry.parent ? elementTypes[entry.element.localName] : 'SVG file';
    const available = selectable(entry);
    hint.textContent = `${type} · ${describeGeometry(available ? entry.bounds : null, entry.contours)}`;
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.setAttribute('aria-label', entry.label);
    checkbox.setAttribute('aria-describedby', hint.id);
    checkbox.disabled = !available;
    checkbox.addEventListener('change', () => toggle(entry));
    name.textContent = entry.label;
    name.title = entry.label;
    details.append(name, hint);
    label.append(checkbox, details);
    rows.set(entry, checkbox);
    if (entry.children.length) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pick-expand';
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-label', `Expand ${entry.label}`);
      const branch = document.createElement('ul');
      branch.hidden = true;
      button.addEventListener('click', () => {
        if (branch.hidden && !branch.childElementCount) {
          addBranchAction(entry, branch);
          addChildren(entry, branch, 0);
        }
        branch.hidden = !branch.hidden;
        button.setAttribute('aria-expanded', String(!branch.hidden));
        button.setAttribute('aria-label', `${branch.hidden ? 'Expand' : 'Collapse'} ${entry.label}`);
        const current = selection();
        if (!branch.hidden) current.scope = entry;
        else if (isInside(current.scope, entry)) current.scope = entry.parent ?? entry;
        update();
      });
      row.append(button, label);
      item.append(row, branch);
    } else {
      row.append(label);
      item.append(row);
    }
    return item;
  }

  function addBranchAction(entry, branch) {
    const children = entry.children.filter(selectable);
    if (children.length < 2) return;
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quiet pick-branch-action';
    button.textContent = 'Select all items';
    button.setAttribute('aria-label', `Select all items in ${entry.label}`);
    button.addEventListener('click', () => {
      if (children.length > maxParts) {
        error.textContent = `This selection contains ${children.length} parts. Select up to ${maxParts} at a time.`;
        return;
      }
      const choice = selection();
      clearOverlapping(choice.selected, entry);
      for (const child of children) choice.selected.add(child);
      choice.scope = entry;
      update();
    });
    row.append(button);
    branch.append(row);
  }

  function addChildren(entry, branch, start) {
    const end = Math.min(start + pageSize, entry.children.length);
    selection().pages.set(entry, end);
    const added = entry.children.slice(start, end).map(treeRow);
    branch.append(...added);
    if (end < entry.children.length) {
      const more = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'quiet';
      button.textContent = 'Show more';
      button.addEventListener('click', () => {
        more.remove();
        const first = addChildren(entry, branch, end);
        selection().scope = entry;
        update();
        first?.querySelector('button, input')?.focus();
      });
      more.append(button);
      branch.append(more);
    }
    return added[0];
  }

  function showDocument() {
    URL.revokeObjectURL(previewUrl);
    const { preview, source } = documents[activeIndex];
    previewUrl = URL.createObjectURL(new Blob([thumbnail(preview)], { type: 'image/svg+xml' }));
    image.src = previewUrl;
    image.alt = source.name;
    const art = byId('picker-art');
    art.style.setProperty('--art-ratio', preview.width / preview.height);
    rows = new Map();
    selection().scope = preview.tree;
    selection().pages.clear();
    const list = document.createElement('ul');
    const item = treeRow(preview.tree);
    list.append(item);
    tree.replaceChildren(list);
    item.querySelector('.pick-expand')?.click();
    update();
  }

  function switchFile(index) {
    if (index === activeIndex) return;
    activeIndex = index;
    showDocument();
  }

  const fileChips = documents.map(({ source }, index) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.id = `picker-file-${index}`;
    chip.className = 'picker-file-chip';
    chip.title = source.name;
    chip.setAttribute('role', 'tab');
    chip.setAttribute('aria-controls', content.id);
    const fileName = document.createElement('span');
    fileName.className = 'picker-file-name';
    fileName.textContent = source.name;
    const countLabel = document.createElement('span');
    countLabel.className = 'picker-file-count';
    chip.append(fileName, countLabel);
    chip.addEventListener('click', () => switchFile(index));
    chip.addEventListener('keydown', event => {
      const last = documents.length - 1;
      const neighbor = {
        ArrowLeft: index === 0 ? last : index - 1,
        ArrowRight: index === last ? 0 : index + 1,
        Home: 0,
        End: last,
      };
      if (!Object.hasOwn(neighbor, event.key)) return;
      event.preventDefault();
      switchFile(neighbor[event.key]);
      fileChips[activeIndex].chip.focus();
    });
    return { chip, countLabel };
  });

  return new Promise(resolve => {
    function cleanup() {
      signal.removeEventListener('abort', abort);
      listeners.abort();
      URL.revokeObjectURL(previewUrl);
      image.removeAttribute('src');
      files.replaceChildren();
      tree.replaceChildren();
      frames.replaceChildren();
      resolve(result);
    }
    function abort() {
      dialog.close();
    }
    signal.throwIfAborted();
    action.hidden = !existingCount;
    append.checked = true;
    byId('picker-existing').textContent = `${existingCount} existing ${existingCount === 1 ? 'part' : 'parts'}`;
    files.replaceChildren(...fileChips.map(({ chip }) => chip));
    files.scrollLeft = 0;
    action.addEventListener('change', update, { signal: listeners.signal });
    byId('picker-cancel').addEventListener('click', () => dialog.close(), { signal: listeners.signal });
    confirm.addEventListener('click', () => {
      result = { jobs: selectedEntries(), replace: replacing() };
      dialog.close();
    }, { signal: listeners.signal });
    dialog.addEventListener('close', cleanup, { once: true, signal: listeners.signal });
    signal.addEventListener('abort', abort, { once: true });
    showDocument();
    dialog.showModal();
    const firstControl = documents.length > 1 ? fileChips[0].chip : tree.querySelector('input:not(:disabled)');
    firstControl?.focus({ preventScroll: true });
  });
}
