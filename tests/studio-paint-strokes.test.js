import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import test from 'node:test';
import { exportGlb } from '../src/export.js';
import { parseGltf } from '../src/gltf.js';
import { PAINT_LIMITS } from '../src/paint-map.js';
import { createStudio } from '../src/studio.js';
import { nameEditOperations } from '../src/studio-edit-names.js';
import {
  addDragPoint,
  createViewportPaint,
  describeStoredBrush,
  hardnessOfFalloff,
  paintStrokesOf,
  planPaintStroke,
} from '../src/studio-paint-strokes.js';
import { createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

// Node has no image decoder: decode the exporter's PNGs (unfiltered rows) so parseGltf sees real pixels.
globalThis.self = globalThis;
const decodeExportedPng = async blob => {
  const bytes = Buffer.from(await blob.arrayBuffer());
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const channels = bytes[25] === 6 ? 4 : 3;
  const idat = [];
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    if (bytes.toString('latin1', offset + 4, offset + 8) === 'IDAT') idat.push(bytes.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      for (let channel = 0; channel < channels; channel += 1) data[(row * width + column) * 4 + channel] = raw[row * (width * channels + 1) + 1 + column * channels + channel];
    }
  }
  return { width, height, data, close() {} };
};

const BRUSH = { radius: 0.3, strength: 0.8, falloff: 'step', color: '#ff3300' };

function boxRecipe(extra = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 1 }, edits: [{ op: 'uv_project', mode: 'cube' }] }],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'hero', label: 'Hero Cube', geometry: 'cube', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
    ...extra,
  };
}

function mount(testContext, recipe = boxRecipe()) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    studio.dispose();
    dom.uninstall();
  };
  testContext.after(release);
  const controller = studio.controller;
  controller.selectNode('hero');
  const messages = [];
  const paint = createViewportPaint({ controller, announce: message => messages.push(message), getBrush: () => BRUSH, isEnabled: () => true });
  return { controller, paint, messages, release };
}

function overObject(paint) {
  for (let pixelY = 40; pixelY < 600; pixelY += 40) {
    for (let pixelX = 40; pixelX < 900; pixelX += 40) {
      if (paint.begin(pixelX, pixelY)) return [pixelX, pixelY];
    }
  }
  return null;
}

function drag(paint) {
  const [pixelX, pixelY] = overObject(paint);
  paint.move(pixelX + 3, pixelY + 3);
  return paint.end();
}

function strokesOfHero(controller) {
  return paintStrokesOf(controller.exportRecipe(), 'hero');
}

test('a drag over a UV-mapped cube adds one stroke with the brush that is shown', testContext => {
  const { controller, paint, messages } = mount(testContext);
  assert.deepEqual(strokesOfHero(controller), []);
  const before = controller.exportRecipe().materials[0];
  const result = drag(paint);
  assert.equal(result.ok, true, JSON.stringify(result));
  const strokes = strokesOfHero(controller);
  assert.equal(strokes.length, 1);
  const [stroke] = strokes;
  assert.deepEqual([stroke.radius, stroke.strength, stroke.hardness, stroke.color], [0.3, 0.8, hardnessOfFalloff('step'), '#ff3300']);
  assert.ok(stroke.points.length >= 1 && stroke.points.every(point => point.length === 3));
  assert.match(describeStoredBrush(BRUSH), /radius 0.3, strength 80%, hardness 1/);
  assert.match(messages.at(-1), /Painted stroke 1 of 64/);
  const after = controller.exportRecipe().materials[0];
  assert.deepEqual(after.pattern.graph.color.layer.base, before.color, 'unpainted areas keep the old colour');
  assert.deepEqual(after.color, [1, 1, 1]);
  assert.equal(after.pattern.mapping, 'uv');
});

test('each drag is one undo step named for what it does, and redo restores it', testContext => {
  const { controller, paint } = mount(testContext);
  drag(paint);
  drag(paint);
  assert.equal(strokesOfHero(controller).length, 2);
  controller.undo();
  assert.equal(strokesOfHero(controller).length, 1);
  controller.undo();
  assert.equal(strokesOfHero(controller).length, 0);
  assert.equal(controller.exportRecipe().materials[0].pattern, undefined);
  controller.redo();
  controller.redo();
  assert.equal(strokesOfHero(controller).length, 2);
  const [operation] = planPaintStroke(controller.exportRecipe(), 'hero', { points: [[0, 0, 0]], radius: 1 }, { hasUvs: true }).operations;
  assert.equal(nameEditOperations([operation]), 'Paint stroke');
  assert.equal(nameEditOperations([{ type: 'set-material', id: 'clay', roughness: 0.2 }]), 'Change material');
});

test('the stroke cap refuses and adds nothing', testContext => {
  const full = Array.from({ length: PAINT_LIMITS.maxStrokes }, (_, index) => ({ points: [[index / 100, 0, 0]], radius: 0.1, strength: 1, hardness: 0.5, color: '#ffffff' }));
  const recipe = boxRecipe();
  recipe.materials[0] = {
    id: 'clay',
    color: [1, 1, 1],
    roughness: 0.6,
    pattern: { type: 'graph', mapping: 'uv', resolution: 512, graph: { color: { layer: { base: [0.6, 0.5, 0.4], top: { paint: { strokes: full, output: 'color' } }, mask: { paint: { strokes: full, output: 'mask' } }, edge: 0.5, softness: 0.5 } } } },
  };
  const { controller, paint, messages } = mount(testContext, recipe);
  const revision = JSON.stringify(controller.exportRecipe());
  const result = drag(paint);
  assert.equal(result.ok, false);
  assert.match(messages.at(-1), /holds 64 paint strokes.*not added/);
  assert.equal(JSON.stringify(controller.exportRecipe()), revision);
  assert.equal(controller.canUndo, false);
});

test('an object without UVs is refused with what to do', () => {
  const recipe = boxRecipe();
  const plan = planPaintStroke(recipe, 'hero', { points: [[0, 0, 0]], radius: 0.2 }, { hasUvs: false });
  assert.equal(plan.ok, false);
  assert.match(plan.message, /no UVs.*uv_project/);
  const textured = boxRecipe();
  textured.materials[0].pattern = { type: 'wood', resolution: 256 };
  assert.match(planPaintStroke(textured, 'hero', { points: [[0, 0, 0]], radius: 0.2 }, { hasUvs: true }).message, /wood pattern/);
});

test('a material shared by two objects is copied so only the painted one changes', () => {
  const recipe = boxRecipe();
  recipe.nodes.push({ id: 'twin', geometry: 'cube', material: 'clay', translation: [2, 0, 0] });
  const plan = planPaintStroke(recipe, 'hero', { points: [[0, 0, 0]], radius: 0.2 }, { hasUvs: true });
  assert.deepEqual(plan.operations.map(operation => operation.type), ['add-material', 'set-node']);
  assert.equal(plan.operations[0].material.id, 'clay-paint');
  assert.equal(nameEditOperations(plan.operations), 'Paint stroke');
});

test('a long drag keeps at most the points one stroke holds', () => {
  const dragState = { points: [], spacing: 1 };
  for (let index = 0; index < 500; index += 1) addDragPoint(dragState, [index * 0.1, 0, 0], 0.1);
  assert.ok(dragState.points.length <= PAINT_LIMITS.maxPoints);
  assert.ok(dragState.points.length >= PAINT_LIMITS.maxPoints / 2);
  assert.equal(dragState.points[0][0], 0);
});

test('strokes survive serialise then load and the exported texture holds the paint', async testContext => {
  const { controller, paint, release } = mount(testContext);
  drag(paint);
  const saved = JSON.parse(JSON.stringify(controller.exportRecipe()));
  assert.equal(paintStrokesOf(saved, 'hero').length, 1);

  const dom = installStudioDom();
  const reloaded = createStudio(dom.container, { recipe: saved, renderer: createFakeRenderer() });
  const reloadedRecipe = reloaded.controller.exportRecipe();
  const reloadedParts = reloaded.controller.scene.parts;
  reloaded.dispose();
  dom.uninstall();
  release();
  assert.deepEqual(paintStrokesOf(reloadedRecipe, 'hero'), paintStrokesOf(saved, 'hero'));

  const part = reloadedParts.find(candidate => candidate.name === 'hero');
  assert.ok(part.geometry.uvs, 'the cube has UVs');
  const bytes = exportGlb(reloadedParts);
  globalThis.self = globalThis;
  globalThis.createImageBitmap = decodeExportedPng;
  const imported = await parseGltf(bytes);
  const image = imported.parts[0].material.map.image;
  assert.ok(image?.data, 'the export holds a base colour image');
  const [stroke] = paintStrokesOf(saved, 'hero');
  const [red, green] = pixelAt(image, uvAt(part.geometry, stroke.points[0]));
  assert.ok(red > 200 && green < 120, `the texel under the stroke is the brush colour, got ${red},${green}`);
  const [clayRed, clayGreen] = pixelAt(image, uvAt(part.geometry, [-0.5, -0.5, 0.5]));
  assert.ok(clayRed < 230 && Math.abs(clayRed - clayGreen) < 90, 'a texel far from the stroke keeps the clay colour');
});

function uvAt(geometry, point) {
  const { positions, indices, uvs } = geometry;
  const at = index => [0, 1, 2].map(axis => positions[index * 3 + axis]);
  const dot = (left, right) => left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
  let best = { error: Infinity, uv: [0, 0] };
  for (let offset = 0; offset + 2 < indices.length; offset += 3) {
    const [first, second, third] = [indices[offset], indices[offset + 1], indices[offset + 2]];
    const origin = at(first);
    const edgeB = at(second).map((value, axis) => value - origin[axis]);
    const edgeC = at(third).map((value, axis) => value - origin[axis]);
    const toPoint = point.map((value, axis) => value - origin[axis]);
    const denominator = dot(edgeB, edgeB) * dot(edgeC, edgeC) - dot(edgeB, edgeC) ** 2;
    const weightB = (dot(edgeC, edgeC) * dot(toPoint, edgeB) - dot(edgeB, edgeC) * dot(toPoint, edgeC)) / denominator;
    const weightC = (dot(edgeB, edgeB) * dot(toPoint, edgeC) - dot(edgeB, edgeC) * dot(toPoint, edgeB)) / denominator;
    const weightA = 1 - weightB - weightC;
    const outside = Math.max(0, -weightA, -weightB, -weightC);
    const planeError = Math.hypot(...toPoint.map((value, axis) => value - weightB * edgeB[axis] - weightC * edgeC[axis]));
    if (outside + planeError < best.error) {
      best = { error: outside + planeError, uv: [0, 1].map(axis => weightA * uvs[first * 2 + axis] + weightB * uvs[second * 2 + axis] + weightC * uvs[third * 2 + axis]) };
    }
  }
  return best.uv;
}

function pixelAt(image, [u, v]) {
  const column = Math.min(image.width - 1, Math.floor(u * image.width));
  const row = Math.min(image.height - 1, Math.floor(v * image.height));
  const offset = (row * image.width + column) * 4;
  return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
}

test('dragging on a plain box says to add UVs and changes nothing', testContext => {
  const recipe = boxRecipe({ geometries: [{ id: 'cube', type: 'box', bevel: 0 }] });
  const { controller, paint, messages } = mount(testContext, recipe);
  const result = drag(paint);
  assert.equal(result.ok, false);
  assert.match(messages.at(-1), /no UVs.*uv_project/);
  assert.equal(controller.canUndo, false);
  assert.deepEqual(paintStrokesOf(controller.exportRecipe(), 'hero'), []);
});

test('a stroke the paint node cannot afford at a high resolution is refused with the reason, not thrown', testContext => {
  const { controller, paint, messages } = mount(testContext);
  drag(paint);
  const material = controller.exportRecipe().materials.find(candidate => candidate.pattern);
  controller.applyImportOperations([{ type: 'set-material', id: material.id, pattern: { ...material.pattern, resolution: 1024 } }]);
  let result = null;
  for (let attempt = 0; attempt < 20 && (result === null || result.ok); attempt += 1) {
    result = drag(paint);
  }
  assert.equal(result.ok, false);
  assert.match(messages.at(-1), /This stroke was not added.*fewer strokes/);
  assert.ok(paintStrokesOf(controller.exportRecipe(), 'hero').length < 20);
});
