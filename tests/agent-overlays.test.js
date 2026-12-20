import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { applyProjection } from '../src/camera.js';
import { box } from '../src/geometry.js';
import {
  OVERLAY_KINDS,
  buildObjectIdLookup,
  collectVisibleLabels,
  idToNodeId,
  normalizeOverlays,
  paintLabels,
  paintOverlays,
} from '../src/agent-overlays.js';
import { OVERLAYS_CAPABILITIES } from '../src/agent-overlays-notes.js';

function createMockCanvasContext() {
  const operations = [];
  return {
    operations,
    font: '',
    textBaseline: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save() { operations.push({ type: 'save' }); },
    restore() { operations.push({ type: 'restore' }); },
    beginPath() { operations.push({ type: 'beginPath' }); },
    closePath() { operations.push({ type: 'closePath' }); },
    rect(x, y, w, h) { operations.push({ type: 'rect', x, y, w, h }); },
    clip() { operations.push({ type: 'clip' }); },
    moveTo(x, y) { operations.push({ type: 'moveTo', x, y }); },
    lineTo(x, y) { operations.push({ type: 'lineTo', x, y }); },
    stroke() { operations.push({ type: 'stroke', strokeStyle: this.strokeStyle, lineWidth: this.lineWidth }); },
    fill() { operations.push({ type: 'fill', fillStyle: this.fillStyle }); },
    fillRect(x, y, w, h) { operations.push({ type: 'fillRect', x, y, w, h, fillStyle: this.fillStyle }); },
    strokeRect(x, y, w, h) { operations.push({ type: 'strokeRect', x, y, w, h, strokeStyle: this.strokeStyle }); },
    fillText(text, x, y) { operations.push({ type: 'fillText', text, x, y, fillStyle: this.fillStyle }); },
    strokeText(text, x, y) { operations.push({ type: 'strokeText', text, x, y, strokeStyle: this.strokeStyle }); },
    setLineDash(dash) { operations.push({ type: 'setLineDash', dash: [...dash] }); },
    measureText(text) { return { width: text.length * 6 }; },
  };
}

function encodeObjectIdRgba(objectId) {
  return [
    objectId & 255,
    (objectId >> 8) & 255,
    (objectId >> 16) & 255,
    255,
  ];
}

function setScreenPixel(pixels, width, height, screenX, screenY, objectId) {
  const glRow = height - 1 - screenY;
  const offset = (glRow * width + screenX) * 4;
  const [r, g, b, a] = encodeObjectIdRgba(objectId);
  pixels[offset] = r;
  pixels[offset + 1] = g;
  pixels[offset + 2] = b;
  pixels[offset + 3] = a;
}

function fillScreenRect(pixels, width, height, minX, minY, maxX, maxY, objectId) {
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      setScreenPixel(pixels, width, height, x, y, objectId);
    }
  }
}

test('OVERLAYS_CAPABILITIES documents overlay kinds and occlusion-tested labels', () => {
  assert.deepEqual([...OVERLAYS_CAPABILITIES.kinds], [...OVERLAY_KINDS]);
  assert.match(OVERLAYS_CAPABILITIES.labels, /occluded_by/);
});

test('normalizeOverlays handles booleans, unique subsets, and invalid values', () => {
  assert.deepEqual(normalizeOverlays(undefined), []);
  assert.deepEqual(normalizeOverlays(false), []);
  assert.deepEqual(normalizeOverlays([]), []);
  assert.deepEqual(normalizeOverlays(true), ['grid', 'axes', 'penetration', 'floating']);
  assert.deepEqual(normalizeOverlays(['axes', 'floating', 'axes']), ['axes', 'floating']);
  assert.throws(() => normalizeOverlays(['grid', 'unknown']), error => error instanceof RangeError && error.fieldPath === 'overlays');
  assert.throws(() => normalizeOverlays('grid'), error => error instanceof RangeError && error.fieldPath === 'overlays');
});

test('buildObjectIdLookup excludes Automatic floor and resolves createAsset mesh IDs', () => {
  const groundPart = { name: 'Automatic floor' };
  const lookup = buildObjectIdLookup(
    [
      groundPart,
      { name: 'crate' },
      { name: 'tree/0', group: 'tree' },
    ],
    { groundPart },
  );
  assert.equal(idToNodeId(0, lookup), null);
  assert.equal(idToNodeId(1, lookup), null);
  assert.equal(idToNodeId(2, lookup), 'crate');
  assert.equal(idToNodeId(3, lookup), 'tree');

  const assetLookup = buildObjectIdLookup(
    [
      groundPart,
      { name: 'HelmetBody' },
      { name: 'Visor', sourceId: 'mesh-1' },
    ],
    {
      groundPart,
      assetNodes: [
        { id: 'mesh-0', label: 'HelmetBody' },
        { id: 'mesh-1', label: 'GlassVisor' },
      ],
    },
  );
  assert.equal(idToNodeId(1, assetLookup), null);
  assert.equal(idToNodeId(2, assetLookup), 'mesh-0');
  assert.equal(idToNodeId(3, assetLookup), 'mesh-1');
});

test('watched parts report shared horizontal and vertical edges, never diagonal or wrapped pixels', () => {
  const pixels = new Uint8Array(4 * 3 * 4);
  const lookup = [null, 'a', 'b', 'c', 'd', 'other'];
  setScreenPixel(pixels, 4, 3, 0, 0, 1);
  setScreenPixel(pixels, 4, 3, 1, 0, 2);
  setScreenPixel(pixels, 4, 3, 0, 1, 3);
  setScreenPixel(pixels, 4, 3, 3, 0, 4);
  setScreenPixel(pixels, 4, 3, 1, 1, 5);
  const labels = collectVisibleLabels({
    nodes: lookup.slice(1).map(id => ({ id })), objectIdPixels: pixels, idToNodeId: lookup,
    width: 4, height: 3, watched: new Set(['a', 'b', 'c', 'd']),
  });
  assert.deepEqual(labels.map(label => label.touchesFrame), [true, true, true, true, undefined]);
  assert.deepEqual(labels.map(label => label.touching?.sort()), [['b', 'c'], ['a'], ['a'], [], undefined]);
});

test('collectVisibleLabels decodes bottom-up objectIdPixels, reports occluded_by and offscreen, and places badges on visible pixels only', () => {
  const width = 64;
  const height = 64;
  const pixels = new Uint8Array(width * height * 4);
  const camera = { eye: [0, 1, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
  const view = mat4.lookAt(mat4.create(), camera.eye, camera.target, camera.up);
  const viewProjection = mat4.multiply(mat4.create(), applyProjection(mat4.create(), camera, width / height), view);

  const objectParts = [
    { name: 'Automatic floor' },
    { name: 'front_crate' },
    { name: 'hidden_sphere' },
    { name: 'split_ring' },
    { name: 'far_offscreen' },
  ];
  const lookup = buildObjectIdLookup(objectParts);

  // Automatic floor covers bottom strip (must be ignored).
  fillScreenRect(pixels, width, height, 0, 50, 63, 63, 1);
  // front_crate occupies center [20..44, 20..44], completely hiding hidden_sphere.
  fillScreenRect(pixels, width, height, 20, 20, 44, 44, 2);
  // split_ring has two visible wings on left and right of front_crate so its centroid (32, 32) hits front_crate!
  fillScreenRect(pixels, width, height, 10, 28, 16, 36, 4);
  fillScreenRect(pixels, width, height, 48, 28, 54, 36, 4);

  const nodes = [
    { id: 'front_crate', label: 'Front Crate', material: 'wood', geometry: 'box', bounds: { min: [-0.5, 0, 0.5], max: [0.5, 1, 1.5] } },
    { id: 'hidden_sphere', label: 'Hidden Sphere', material: 'gold', geometry: 'sphere', bounds: { min: [-0.3, 0.2, -0.5], max: [0.3, 0.8, 0.1] } },
    { id: 'split_ring', label: 'Split Ring', material: 'steel', geometry: 'ring', bounds: { min: [-1.2, 0.2, 0], max: [1.2, 0.8, 0.5] } },
    { id: 'far_offscreen', label: 'Offscreen Prop', material: 'wood', geometry: 'box', bounds: { min: [50, 0, 0], max: [51, 1, 1] } },
  ];

  const labels = collectVisibleLabels({
    nodes,
    objectIdPixels: pixels,
    idToNodeId: lookup,
    viewProjection,
    width,
    height,
    materialTags: new Map([['wood', 'surface'], ['gold', 'surface'], ['steel', 'unlit']]),
    meshInfo: new Map([['sphere', { problems: ['open_boundary'], faceTags: ['top'] }]]),
  });

  assert.equal(labels.length, 4);

  const front = labels.find(entry => entry.id === 'front_crate');
  assert.equal(front.visible, true);
  assert.equal(front.offscreen, false);
  assert.equal(front.visiblePixels, 25 * 25);
  assert.deepEqual(front.occluded_by, []);

  const hidden = labels.find(entry => entry.id === 'hidden_sphere');
  assert.equal(hidden.visible, false);
  assert.equal(hidden.offscreen, false);
  assert.equal(hidden.visiblePixels, 0);
  assert.deepEqual(hidden.occluded_by, ['front_crate']);
  assert.deepEqual(hidden.problems, ['open_boundary']);

  const split = labels.find(entry => entry.id === 'split_ring');
  assert.equal(split.visible, true);
  assert.equal(split.tag, 'unlit');
  // Badge MUST land on an actual pixel of split_ring (object ID 4), never on front_crate at (32, 32)!
  const glRow = height - 1 - split.y;
  const offset = (glRow * width + split.x) * 4;
  const pixelId = pixels[offset] + pixels[offset + 1] * 256 + pixels[offset + 2] * 65536;
  assert.equal(pixelId, 4);

  const offscreen = labels.find(entry => entry.id === 'far_offscreen');
  assert.equal(offscreen.visible, false);
  assert.equal(offscreen.offscreen, true);
  assert.deepEqual(offscreen.occluded_by, []);

  // paintLabels draws only visible labels.
  const context = createMockCanvasContext();
  paintLabels(context, labels);
  const paintedTexts = context.operations.filter(op => op.type === 'fillText').map(op => op.text);
  assert.ok(paintedTexts.some(text => text.includes('Front Crate')));
  assert.ok(paintedTexts.some(text => text.includes('Split Ring')));
  assert.equal(paintedTexts.some(text => text.includes('Hidden Sphere')), false);
  assert.equal(paintedTexts.some(text => text.includes('Offscreen Prop')), false);
});

test('collectVisibleLabels sorts occluded_by by pixel count descending and caps at 4 IDs', () => {
  const width = 40;
  const height = 40;
  const pixels = new Uint8Array(width * height * 4);
  const camera = { eye: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
  const view = mat4.lookAt(mat4.create(), camera.eye, camera.target, camera.up);
  const viewProjection = mat4.multiply(mat4.create(), applyProjection(mat4.create(), camera, width / height), view);

  const parts = ['occ1', 'occ2', 'occ3', 'occ4', 'occ5', 'target'].map(name => ({ name }));
  const lookup = buildObjectIdLookup(parts);
  fillScreenRect(pixels, width, height, 10, 10, 29, 13, 1); // occ1: 4 rows = 80 px
  fillScreenRect(pixels, width, height, 10, 14, 29, 19, 2); // occ2: 6 rows = 120 px
  fillScreenRect(pixels, width, height, 10, 20, 29, 21, 3); // occ3: 2 rows = 40 px
  fillScreenRect(pixels, width, height, 10, 22, 29, 26, 4); // occ4: 5 rows = 100 px
  fillScreenRect(pixels, width, height, 10, 27, 29, 27, 5); // occ5: 1 row  = 20 px

  const labels = collectVisibleLabels({
    nodes: [{ id: 'target', bounds: { min: [-0.8, -0.8, -0.2], max: [0.8, 0.8, 0.2] } }],
    objectIdPixels: pixels,
    idToNodeId: lookup,
    viewProjection,
    width,
    height,
  });

  assert.equal(labels[0].visible, false);
  assert.deepEqual(labels[0].occluded_by, ['occ2', 'occ4', 'occ1', 'occ3']);
});

test('paintOverlays renders grid, axes, penetration mask + tag, and floating drop-line + gap pill', () => {
  const width = 120;
  const height = 90;
  const camera = { eye: [4, 3, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
  const cube = box(0, 1);
  const parts = [
    { name: 'crate_a', geometry: cube, matrix: mat4.fromTranslation(mat4.create(), [0, 0.5, 0]) },
    { name: 'crate_b', geometry: cube, matrix: mat4.fromTranslation(mat4.create(), [0.7, 0.5, 0]) },
    { name: 'floater', geometry: cube, matrix: mat4.fromTranslation(mat4.create(), [-1.5, 2.0, 0]) },
  ];
  const lookup = buildObjectIdLookup(parts);
  const pixels = new Uint8Array(width * height * 4);
  fillScreenRect(pixels, width, height, 40, 30, 75, 65, 1);

  const findings = [
    { code: 'PENETRATION', node_id: 'crate_a', peer_node_id: 'crate_b', measured: { depth_m: 0.3, axis: [1, 0, 0] } },
    { code: 'FLOATING', node_id: 'floater', measured: { gap_m: 1.5, ground_y: 0 } },
  ];

  const context = createMockCanvasContext();
  const report = paintOverlays(context, {
    overlays: true,
    width,
    height,
    camera,
    parts,
    findings,
    objectIdPixels: pixels,
    idToNodeId: lookup,
  });

  assert.deepEqual(report.drawn, ['grid', 'axes', 'penetration', 'floating']);
  assert.equal(report.counts.penetration, 1);
  assert.equal(report.counts.floating, 1);

  const texts = context.operations.filter(op => op.type === 'fillText').map(op => op.text);
  assert.ok(texts.some(text => /^-?\d+m$/.test(text)), 'grid renders meter label');
  assert.ok(texts.includes('X 1m') && texts.includes('Y 1m') && texts.includes('Z 1m'), 'axes triad renders all three labels');
  assert.ok(texts.some(text => text.includes('PENETRATION 0.3m (crate_a / crate_b)')), 'penetration tag renders');
  assert.ok(texts.some(text => text === '1.5m gap'), 'floating gap pill renders');

  const hasPenetrationMask = context.operations.some(op => op.type === 'fillRect' && op.fillStyle === 'rgba(255, 23, 68, 0.35)');
  assert.equal(hasPenetrationMask, true);
  const hasPenetrationStroke = context.operations.some(op => op.type === 'strokeRect' && op.strokeStyle === '#ff1744');
  assert.equal(hasPenetrationStroke, true);
  const hasFloatingStroke = context.operations.some(op => op.type === 'stroke' && op.strokeStyle === '#ffb300');
  assert.equal(hasFloatingStroke, true);

  // Offscreen world origin triggers inset axes triad cleanly.
  const farCamera = { eye: [50, 3, 55], target: [50, 0.5, 50], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };
  const insetContext = createMockCanvasContext();
  paintOverlays(insetContext, { overlays: ['axes'], width, height, camera: farCamera });
  const insetTexts = insetContext.operations.filter(op => op.type === 'fillText').map(op => op.text);
  assert.ok(insetTexts.includes('X 1m') && insetTexts.includes('Y 1m') && insetTexts.includes('Z 1m'));
});
