const SVG = 'http://www.w3.org/2000/svg';
const XLINK = 'http://www.w3.org/1999/xlink';
const geometry = {
  g: '', path: 'd', polygon: 'points', polyline: 'points',
  rect: 'x y width height rx ry', circle: 'cx cy r', ellipse: 'cx cy rx ry',
  line: 'x1 y1 x2 y2', image: 'x y width height preserveAspectRatio',
  svg: 'x y width height viewBox preserveAspectRatio',
};
const containers = new Set(['g', 'svg']);
const definitionGeometry = { clipPath: 'clipPathUnits', use: 'x y' };
const appearance = new Set((
  'color fill fill-opacity fill-rule clip-rule stroke stroke-width stroke-opacity stroke-linecap ' +
  'stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity display visibility overflow'
).split(' '));
const ignored = new Set(['title', 'desc', 'metadata']);
const definitions = new Set(['defs', 'clipPath']);
const unsupported = ['filter', 'mask', 'vector-effect', 'marker-start', 'marker-mid', 'marker-end'];
const serializer = new XMLSerializer();
let resourceId = 0;

function svg(name, attrs = {}) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function copyAppearance(source, target, reference) {
  const styles = source.style;
  for (const name of unsupported) {
    const value = styles?.getPropertyValue(name) || source.getAttribute(name);
    if (value && value.trim() !== 'none') throw new Error(`Unsupported SVG attribute ${name}.`);
  }
  if (styles?.getPropertyValue('transform')) throw new Error('Use a transform attribute for SVG transforms.');
  for (const name of appearance) {
    const inline = styles?.getPropertyValue(name);
    const value = inline || source.getAttribute(name);
    if (value === null || value === '') continue;
    if (/[\\()]/.test(value) && !/^(?:rgba?|hsla?)\([\d.,%+ /-]+\)$/i.test(value.trim())) {
      throw new Error(`Unsupported value for ${name}.`);
    }
    if (name === 'stroke-width' && /%|(?:em|ex|rem|ch|vw|vh)\s*$/i.test(value)) {
      throw new Error('Use an absolute stroke width.');
    }
    target.setAttribute(name, value);
  }
  const clip = (styles?.getPropertyValue('clip-path') || source.getAttribute('clip-path'))?.trim();
  if (clip && clip !== 'none') {
    const local = /^url\(\s*(["']?)#([^\s"'()\\#]+)\1\s*\)$/i.exec(clip);
    if (!local) throw new Error('Clip paths must use a local SVG reference.');
    target.setAttribute('clip-path', `url(#${reference(local[2], 'clipPath')})`);
  }
}

function copyNode(source, reference, inDefinition = false) {
  const name = source.localName;
  if (ignored.has(name) || (!inDefinition && definitions.has(name))) return null;
  const attributes = Object.hasOwn(geometry, name) ? geometry[name] :
    inDefinition && Object.hasOwn(definitionGeometry, name) ? definitionGeometry[name] : undefined;
  if (source.namespaceURI !== SVG || attributes === undefined) {
    throw new Error(`Unsupported SVG element <${name}>.`);
  }
  if (name === 'svg' && ['width', 'height'].some(attr => !source.hasAttribute(attr))) {
    throw new Error('Nested SVG elements need explicit width and height.');
  }
  const node = svg(name);
  copyAppearance(source, node, reference);
  for (const attr of attributes.split(' ').filter(Boolean)) {
    if (!source.hasAttribute(attr)) continue;
    const value = source.getAttribute(attr);
    if (/%|(?:em|ex|rem|ch|vw|vh)\s*$/i.test(value)) throw new Error(`Use absolute dimensions for ${attr}.`);
    node.setAttribute(attr, value);
  }
  if (source.hasAttribute('transform')) node.setAttribute('transform', source.getAttribute('transform'));
  if (name === 'use') {
    const href = source.getAttribute('href') ?? source.getAttributeNS(XLINK, 'href') ?? '';
    if (!/^#[^\s"'()\\#]+$/.test(href)) throw new Error('Clip shapes must use a local SVG reference.');
    node.setAttribute('href', `#${reference(href.slice(1), 'shape')}`);
  }
  if (name === 'image') {
    const href = source.getAttribute('href') ?? source.getAttributeNS(XLINK, 'href') ?? '';
    if (!/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z\d+/=\s]+$/i.test(href)) {
      throw new Error('Images must be embedded PNG, JPEG, WebP, or GIF data.');
    }
    node.setAttribute('href', href.replace(/\s/g, ''));
  }
  return node;
}

async function pathContours(path, checkpoint) {
  const commands = path.getAttribute('d') ?? '';
  let count = 0;
  const chunkSize = 16 * 1024;
  for (let offset = 0; offset < commands.length; offset += chunkSize) {
    const pause = checkpoint();
    if (pause) await pause;
    count += (commands.slice(offset, offset + chunkSize).match(/[Mm]/g) ?? []).length;
  }
  return count;
}

const emptyBounds = () => ({ x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity });
const sizeOf = ({ x, y, right, bottom }) => ({ x, y, width: right - x, height: bottom - y });

function includeBounds(target, bounds) {
  target.x = Math.min(target.x, bounds.x);
  target.y = Math.min(target.y, bounds.y);
  target.right = Math.max(target.right, bounds.right);
  target.bottom = Math.max(target.bottom, bounds.bottom);
}

async function measure(part, shapes, checkpoint, report, inspection) {
  const host = svg('svg', { width: 1, height: 1, 'aria-hidden': 'true' });
  host.classList.add('measure');
  host.append(part);
  document.body.append(host);
  const bounds = emptyBounds();
  let contours = 0;
  let images = 0;
  try {
    const toHost = host.getScreenCTM().inverse();
    for (const [index, node] of shapes.entries()) {
      const pause = checkpoint();
      if (pause) {
        report(index / shapes.length);
        await pause;
      }
      if (!node.getClientRects().length) continue;
      const style = getComputedStyle(node);
      if (style.visibility !== 'visible') continue;
      const { x, y, width, height } = node.getBBox();
      const screen = node.getScreenCTM();
      if (!screen) continue;
      const matrix = toHost.multiply(screen);
      let nodeContours = 0;
      if (node.localName === 'image') {
        images++;
      } else if (node.localName === 'path') {
        nodeContours = await pathContours(node, checkpoint);
      } else {
        nodeContours = 1;
      }
      contours += nodeContours;
      const widthOfStroke = node.localName === 'image' || style.stroke === 'none' ? 0 : parseFloat(style.strokeWidth);
      const join = ['miter', 'miter-clip'].includes(style.strokeLinejoin) ?
        Math.max(1, Number(style.strokeMiterlimit)) : 1;
      const cap = style.strokeLinecap === 'square' ? Math.SQRT2 : 1;
      const margin = widthOfStroke / 2 * Math.max(join, cap);
      const shapeBounds = emptyBounds();
      for (const px of [x - margin, x + width + margin]) {
        for (const py of [y - margin, y + height + margin]) {
          const x = matrix.a * px + matrix.c * py + matrix.e;
          const y = matrix.b * px + matrix.d * py + matrix.f;
          includeBounds(shapeBounds, { x, y, right: x, bottom: y });
        }
      }
      includeBounds(bounds, shapeBounds);
      if (inspection) {
        const entry = inspection.entries.get(node);
        entry.bounds = shapeBounds;
        entry.contours = nodeContours;
      }
    }
    const result = sizeOf(bounds);
    if (!Object.values(result).every(Number.isFinite) || result.width <= 0 || result.height <= 0) {
      throw new Error('A part has no measurable geometry.');
    }
    if (inspection) {
      for (const [node, entry] of inspection.entries) {
        const pause = checkpoint();
        if (pause) await pause;
        if (inspection.objectClips.has(node.getAttribute('clip-path'))) {
          const { x, y, width, height } = node.getBBox();
          entry.clipBox = { x, y, width, height };
        }
      }
    }
    return { ...result, contours, images };
  } finally {
    host.remove();
  }
}

export async function prepareSvg(text, name, checkpoint) {
  if (/<!DOCTYPE/i.test(text)) throw new Error('SVG document types are unsupported.');
  const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  if (root.localName !== 'svg' || root.namespaceURI !== SVG) throw new Error('Invalid SVG document.');
  const { width, height } = root.viewBox.baseVal;
  const viewBox = [width, height].every(value => Number.isFinite(value) && value > 0) ? { width, height } : null;
  const children = [];
  for (const child of root.children) {
    const pause = checkpoint();
    if (pause) await pause;
    if (!ignored.has(child.localName) && !definitions.has(child.localName)) children.push(child);
  }
  const resources = new Map();
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let element = walker.nextNode(); element; element = walker.nextNode()) {
    const pause = checkpoint();
    if (pause) await pause;
    const id = element.getAttribute('id');
    if (id && !resources.has(id)) resources.set(id, element);
  }
  return { name, root, children, resources, viewBox, grouped: children.every(child => child.localName === 'g') };
}

async function copyChildren(children, parent, copy, checkpoint) {
  // Walk depth-first without recursing or copying a large list of siblings at once.
  const stack = [children[Symbol.iterator]()];
  while (stack.length) {
    const pause = checkpoint();
    if (pause) await pause;
    const next = stack.at(-1).next();
    if (next.done) {
      stack.pop();
      parent = parent.parentNode;
      continue;
    }
    const clean = copy(next.value, parent);
    if (!clean) continue;
    parent.append(clean);
    if (next.value.childElementCount) {
      stack.push(next.value.children[Symbol.iterator]());
      parent = clean;
    }
  }
}

function entryFor(element, parent, label) {
  const names = { g: 'Group', svg: 'Nested SVG', path: 'Path', image: 'Image' };
  const type = names[element.localName] ?? element.localName;
  return {
    element, parent, children: [],
    label: label ?? (element.getAttribute('id') || `${type} ${parent.children.length + 1}`),
    bounds: emptyBounds(), contours: 0,
  };
}

async function finishTree(entries, checkpoint) {
  const ordered = [...entries.values()];
  for (let index = ordered.length - 1; index >= 0; index--) {
    const pause = checkpoint();
    if (pause) await pause;
    const entry = ordered[index];
    const bounds = sizeOf(entry.bounds);
    if (entry.parent) entry.parent.contours += entry.contours;
    if (bounds.width >= 0 && bounds.height >= 0) {
      if (entry.parent) includeBounds(entry.parent.bounds, entry.bounds);
      entry.bounds = bounds;
    } else {
      entry.bounds = null;
    }
  }
}

export async function importPart({ root, children, name, resources }, selection, checkpoint, report, inspect = false) {
  if (root.hasAttribute('transform')) throw new Error('Move the root transform to a group before importing.');
  if (!children.length) throw new Error('The SVG is empty.');
  const node = svg('g');
  const shapes = [];
  const references = new Map();
  const fixedClips = [];
  const rootEntry = inspect ? entryFor(root, null, name) : null;
  const entries = inspect ? new Map([[node, rootEntry]]) : null;
  const reference = (id, kind) => {
    const source = resources.get(id);
    const name = source?.localName;
    const valid = kind === 'clipPath' ? name === 'clipPath' :
      Object.hasOwn(geometry, name) && !containers.has(name) && name !== 'image';
    if (!valid || source.namespaceURI !== SVG) throw new Error(`Missing or unsupported SVG ${kind} reference #${id}.`);
    if (!references.has(source)) references.set(source, `vector-nest-ref-${++resourceId}`);
    return references.get(source);
  };
  copyAppearance(root, node, reference);
  let target = node;
  const ancestors = [];
  for (let ancestor = selection?.parent; ancestor; ancestor = ancestor.parent) ancestors.push(ancestor);
  for (const ancestor of ancestors.reverse()) {
    const context = ancestor.element === root ? node : copyNode(ancestor.element, reference);
    if (context !== node) {
      target.append(context);
      target = context;
    }
    if (ancestor.clipBox) fixedClips.push({ context, box: ancestor.clipBox });
  }
  const selectedElements = selection && selection.element !== root ? [selection.element] : children;
  await copyChildren(selectedElements, target, (source, parent) => {
    const clean = copyNode(source, reference);
    if (clean && !containers.has(clean.localName)) shapes.push(clean);
    if (clean && entries) {
      const parentEntry = entries.get(parent);
      const entry = entryFor(source, parentEntry);
      parentEntry.children.push(entry);
      entries.set(clean, entry);
    }
    return clean;
  }, checkpoint);
  const objectClips = new Set();
  if (references.size) {
    const defs = svg('defs');
    // Copy only the referenced definitions. Copying a clip can discover another local reference.
    const copyDefinition = source => copyNode(source, reference, true);
    for (const [source, id] of references) {
      const pause = checkpoint();
      if (pause) await pause;
      const definition = copyDefinition(source);
      definition.setAttribute('id', id);
      await copyChildren(source.children, definition, copyDefinition, checkpoint);
      defs.append(definition);
      if (source.getAttribute('clipPathUnits') === 'objectBoundingBox') {
        const clip = `url(#${id})`;
        objectClips.add(clip);
        for (const { context, box } of fixedClips) {
          if (context.getAttribute('clip-path') !== clip) continue;
          const absolute = definition.cloneNode(true);
          const absoluteId = `vector-nest-ref-${++resourceId}`;
          absolute.setAttribute('id', absoluteId);
          absolute.setAttribute('clipPathUnits', 'userSpaceOnUse');
          absolute.setAttribute('transform', `translate(${box.x} ${box.y}) scale(${box.width} ${box.height}) ${definition.getAttribute('transform') ?? ''}`);
          defs.append(absolute);
          context.setAttribute('clip-path', `url(#${absoluteId})`);
        }
      }
    }
    node.prepend(defs);
  }
  report(0);
  const inspection = inspect ? { entries, objectClips } : null;
  const bounds = await measure(node, shapes, checkpoint, report, inspection);
  if (entries) await finishTree(entries, checkpoint);
  return { label: selection?.label ?? name, node, ...bounds, tree: rootEntry };
}

function positionedPart(part, { x, y, angle, minX, minY }) {
  const group = svg('g', {
    transform: `translate(${x - minX} ${y - minY}) rotate(${angle}) translate(${-part.x} ${-part.y})`,
  });
  group.append(part.node.cloneNode(true));
  return group;
}

export function serializePart(node) {
  return new Blob([serializer.serializeToString(node)], { type: 'image/svg+xml' });
}

export async function restorePartNode(svg) {
  const node = new DOMParser().parseFromString(await svg.text(), 'image/svg+xml').documentElement;
  if (node.localName !== 'g' || node.namespaceURI !== SVG) throw new Error('Invalid saved SVG part.');
  // The standalone fragment declares the namespace that the sheet already provides.
  node.removeAttribute('xmlns');
  for (const definition of node.querySelectorAll('[id^="vector-nest-ref-"]')) {
    const match = /^vector-nest-ref-(\d+)$/.exec(definition.id);
    if (match) resourceId = Math.max(resourceId, Number(match[1]));
  }
  return node;
}

export function sheetSvg(sheet, parts, { width, height }, seed) {
  const root = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}` });
  if (seed !== undefined) root.setAttribute('data-vector-nest-seed', String(seed));
  for (const position of sheet) root.append(positionedPart(parts.get(position.id), position));
  return serializer.serializeToString(root);
}

export function rasterSvg(part, rotation, cols, rows, step, samples) {
  const root = svg('svg', {
    width: cols * samples, height: rows * samples, viewBox: `0 0 ${cols * step} ${rows * step}`,
  });
  const drawing = positionedPart(part, { ...rotation, x: 0, y: 0 });
  // Closed cutting paths occupy their interiors even when the source paints only their outlines.
  for (const element of drawing.querySelectorAll('path, rect, circle, ellipse, polygon')) {
    if (element.closest('defs')) continue;
    if (element.localName === 'path' && !/[zZ]/.test(element.getAttribute('d') ?? '')) continue;
    element.setAttribute('fill', 'black');
    element.setAttribute('fill-opacity', '1');
  }
  root.append(drawing);
  return serializer.serializeToString(root);
}

export function thumbnail(part) {
  const root = svg('svg', { viewBox: `${part.x} ${part.y} ${part.width} ${part.height}` });
  root.append(part.node.cloneNode(true));
  return serializer.serializeToString(root);
}
