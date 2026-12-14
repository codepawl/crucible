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
  hardnessOfFalloff,
  paintStrokesOf,
  planPaintStroke,
} from '../src/studio-paint-strokes.js';
import { createPaintModePanel } from '../src/studio-paint-mode.js';
import { byDataset, createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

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

test('painting on a shared material is one undo step that restores both objects and the material list', testContext => {
  const recipe = boxRecipe();
  recipe.nodes.push({ id: 'twin', geometry: 'cube', material: 'clay', translation: [2, 0, 0] });
  const { controller, paint } = mount(testContext, recipe);
  const before = JSON.stringify(controller.exportRecipe());
  drag(paint);
  const painted = controller.exportRecipe();
  assert.equal(painted.materials.length, 2);
  assert.equal(painted.nodes.find(node => node.id === 'twin').material, 'clay');
  assert.notEqual(painted.nodes.find(node => node.id === 'hero').material, 'clay');
  assert.equal(controller.undo(), true);
  assert.equal(JSON.stringify(controller.exportRecipe()), before);
  assert.equal(controller.canUndo, false, 'the copy and the stroke were one step');
});

test('a drag that is cancelled, or ends after painting was switched off, commits nothing', testContext => {
  let enabled = true;
  const { controller, messages } = mount(testContext);
  let released = 0;
  const paint = createViewportPaint({ controller, announce: message => messages.push(message), getBrush: () => BRUSH, isEnabled: () => enabled });
  const [pixelX, pixelY] = overObject(paint);
  paint.onRelease(() => { released += 1; });
  paint.move(pixelX + 3, pixelY + 3);
  paint.cancel();
  assert.equal(released, 1, 'the pointer capture is released');
  assert.equal(paint.dragging, false);
  assert.equal(paint.end(), null);
  assert.equal(controller.canUndo, false);
  paint.begin(pixelX, pixelY);
  enabled = false;
  assert.equal(paint.end(), null);
  assert.deepEqual(strokesOfHero(controller), []);
});

test('a plain click paints exactly one dab', testContext => {
  const { controller, paint } = mount(testContext);
  const [pixelX, pixelY] = overObject(paint);
  paint.cancel();
  paint.begin(pixelX, pixelY);
  assert.equal(paint.end().ok, true);
  const strokes = strokesOfHero(controller);
  assert.equal(strokes.length, 1);
  assert.equal(strokes[0].points.length, 1);
});

test('a material tint over a pattern colour is refused, and a graph without a colour node keeps its look', () => {
  const recipe = boxRecipe();
  recipe.materials[0].pattern = { type: 'graph', mapping: 'uv', resolution: 256, graph: { color: [0.2, 0.3, 0.4] } };
  const plan = planPaintStroke(recipe, 'hero', { points: [[0, 0, 0]], radius: 0.2 }, { hasUvs: true });
  assert.equal(plan.ok, false);
  assert.match(plan.message, /multiplies its pattern colour by a tint.*white/);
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

// The texture is read from a studio reloaded from the saved recipe, the way a person reopens the file.
async function exportedBaseImage(controller, release) {
  const saved = JSON.parse(JSON.stringify(controller.exportRecipe()));
  release();
  const dom = installStudioDom();
  const reloaded = createStudio(dom.container, { recipe: saved, renderer: createFakeRenderer() });
  const parts = reloaded.controller.scene.parts;
  reloaded.dispose();
  dom.uninstall();
  const bytes = exportGlb(parts);
  globalThis.self = globalThis;
  globalThis.createImageBitmap = decodeExportedPng;
  const imported = await parseGltf(bytes);
  return imported.parts[0].material.map.image;
}

const PICKED = '#fc9132';
const PICKED_BYTES = [0xfc, 0x91, 0x32];
const FULL_BRUSH = { radius: 0.3, strength: 1, falloff: 'step', color: PICKED };

async function paintedTexel(testContext, recipe) {
  const { controller, messages, release } = mount(testContext, recipe);
  const paint = createViewportPaint({ controller, announce: message => messages.push(message), getBrush: () => FULL_BRUSH, isEnabled: () => true });
  const result = drag(paint);
  assert.equal(result.ok, true, JSON.stringify(messages));
  const [stroke] = strokesOfHero(controller);
  const part = controller.scene.parts.find(candidate => candidate.name === 'hero');
  const image = await exportedBaseImage(controller, release);
  return { controller, stroke, part, image, texel: pixelAt(image, uvAt(part.geometry, stroke.points[0])) };
}

function assertNear(actual, expected, label) {
  actual.forEach((channel, index) => assert.ok(Math.abs(channel - expected[index]) <= 3, `${label}: ${actual} should be ${expected}`));
}

test('the painted texel is under the hit point for a scaled and rotated node, a parented node and a node edited after its UVs', async testContext => {
  const scaledAndRotated = boxRecipe();
  Object.assign(scaledAndRotated.nodes[0], { rotation: [0.2588, 0.3, 0.1, 0.9], scale: [2, 0.5, 1.5] });
  const parented = boxRecipe();
  parented.nodes.unshift({ id: 'rig', translation: [1, 0, 0], rotation: [0, 0.70710678, 0, 0.70710678], scale: [2, 2, 2] });
  parented.nodes[1].parent = 'rig';
  const edited = boxRecipe();
  edited.geometries[0].edits.push({ op: 'subdivide', levels: 1 });
  for (const [label, recipe] of [['scaled and rotated', scaledAndRotated], ['parented', parented], ['subdivided after uv_project', edited]]) {
    const { texel } = await paintedTexel(testContext, recipe);
    assertNear(texel, PICKED_BYTES, label);
  }
});

test('a full strength, full hardness stroke exports the picked colour under its centre, and bare texels keep the old look', async testContext => {
  const { controller, stroke, part, image, texel } = await paintedTexel(testContext, boxRecipe());
  assert.equal(stroke.color, PICKED, 'the stored stroke colour is the picked colour');
  assertNear(texel, PICKED_BYTES, 'texel under the stroke centre');
  const clayByte = value => Math.round(255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055));
  const [bareRed, bareGreen, bareBlue] = pixelAt(image, uvAt(part.geometry, [-0.5, -0.5, 0.5]));
  [bareRed, bareGreen, bareBlue].forEach((channel, index) => assert.ok(Math.abs(channel - clayByte([0.6, 0.5, 0.4][index])) <= 3, `bare texel ${bareRed},${bareGreen},${bareBlue} keeps the clay colour`));
});

test('a graph material without a colour node keeps its look before the first stroke', async testContext => {
  const recipe = boxRecipe();
  recipe.materials[0].pattern = { type: 'graph', mapping: 'uv', resolution: 512, graph: { roughness: 0.3 } };
  const { controller, paint } = mount(testContext, recipe);
  drag(paint);
  const material = controller.exportRecipe().materials[0];
  assert.deepEqual(material.color, [1, 1, 1], 'the tint steps aside because the pattern carries the colour');
  assert.deepEqual(material.pattern.graph.color.layer.base, [0.6, 0.5, 0.4]);
  assert.equal(material.pattern.graph.roughness, 0.3);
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

function primitiveRecipe(geometry) {
  return boxRecipe({ geometries: [{ id: 'cube', ...geometry }] });
}

const partOfHero = controller => controller.scene.parts.find(candidate => candidate.name === 'hero');

test('the first stroke on a primitive unwraps it, paints it and undoes as one step', testContext => {
  for (const geometry of [{ type: 'box' }, { type: 'cylinder' }, { type: 'icoSphere', subdivisions: 3 }, { type: 'cone' }]) {
    const { controller, paint, messages, release } = mount(testContext, primitiveRecipe(geometry));
    const positionsBefore = new Set(Array.from(partOfHero(controller).geometry.positions));
    assert.equal(Boolean(partOfHero(controller).geometry.uvs), false, geometry.type);
    const result = drag(paint);
    assert.equal(result.ok, true, `${geometry.type}: ${JSON.stringify(messages)}`);
    assert.equal(Boolean(partOfHero(controller).geometry.uvs), true, geometry.type);
    assert.equal(strokesOfHero(controller).length, 1);
    assert.match(messages.at(-1), /^Unwrapped Hero Cube so it can be painted\. Painted stroke 1 of 64/);
    assert.deepEqual(new Set(Array.from(partOfHero(controller).geometry.positions)), positionsBefore, 'the surface does not move');
    controller.undo();
    assert.equal(Boolean(partOfHero(controller).geometry.uvs), false, `${geometry.type} undo restores no UVs`);
    assert.deepEqual(strokesOfHero(controller), []);
    assert.deepEqual(controller.exportRecipe().geometries.map(entry => entry.type), [geometry.type]);
    assert.equal(controller.canUndo, false, 'one undo step held both');
    controller.redo();
    assert.equal(Boolean(partOfHero(controller).geometry.uvs), true);
    assert.equal(strokesOfHero(controller).length, 1);
    release();
  }
});

test('the unwrap is the same for the same object and a second stroke does not unwrap again', testContext => {
  const first = mount(testContext, primitiveRecipe({ type: 'cylinder' }));
  drag(first.paint);
  const firstUvs = Array.from(partOfHero(first.controller).geometry.uvs);
  const geometriesBefore = JSON.stringify(first.controller.exportRecipe().geometries);
  drag(first.paint);
  assert.equal(JSON.stringify(first.controller.exportRecipe().geometries), geometriesBefore);
  assert.doesNotMatch(first.messages.at(-1), /Unwrapped/);
  first.release();
  const second = mount(testContext, primitiveRecipe({ type: 'cylinder' }));
  drag(second.paint);
  assert.deepEqual(Array.from(partOfHero(second.controller).geometry.uvs), firstUvs);
});

test('an object that already has UVs keeps its geometry bytes when painted', testContext => {
  const { controller, paint } = mount(testContext);
  const before = JSON.stringify(controller.exportRecipe().geometries);
  drag(paint);
  assert.equal(JSON.stringify(controller.exportRecipe().geometries), before);
});

test('an object over the unwrap size limit keeps the refusal and changes nothing', testContext => {
  const { controller, paint, messages } = mount(testContext, primitiveRecipe({ type: 'icoSphere', subdivisions: 6 }));
  const result = drag(paint);
  assert.equal(result.ok, false);
  assert.match(messages.at(-1), /no UVs.*more than the 25000.*UV tab/);
  assert.equal(controller.canUndo, false);
  assert.deepEqual(strokesOfHero(controller), []);
});

test('a stroke the paint node refuses does not unwrap the object', testContext => {
  const recipe = primitiveRecipe({ type: 'box' });
  recipe.materials[0].pattern = { type: 'wood', resolution: 256 };
  const { controller, paint, messages } = mount(testContext, recipe);
  const result = drag(paint);
  assert.equal(result.ok, false);
  assert.match(messages.at(-1), /wood pattern/);
  assert.equal(controller.canUndo, false);
});

for (const geometry of [{ type: 'box' }, { type: 'cylinder' }, { type: 'icoSphere', subdivisions: 3 }]) {
  test(`the painted texel is under the hit point after the first stroke unwrapped a ${geometry.type}`, async testContext => {
    const { texel } = await paintedTexel(testContext, primitiveRecipe(geometry));
    assertNear(texel, PICKED_BYTES, geometry.type);
  });
}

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

function refusalMessageFor(parts) {
  const messages = [];
  const controller = { selectedNodeId: 'hero', scene: { parts }, exportRecipe: () => boxRecipe(), applyImportOperations: () => assert.fail('a refused object must not be edited') };
  const paint = createViewportPaint({ controller, announce: message => messages.push(message), getBrush: () => BRUSH, isEnabled: () => true });
  assert.equal(paint.begin(100, 100), false, 'the click falls through to the viewport');
  assert.equal(paint.dragging, false);
  return messages;
}

test('a skinned object is refused with why, before any stroke starts', () => {
  const skinnedPart = { name: 'hero', matrix: new Float32Array(16), geometry: { positions: new Float32Array(9) }, skin: { joints: [] } };
  const messages = refusalMessageFor([skinnedPart]);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /skin or shape keys.*before it is rigged/);
});

test('an object drawn as a material slot or as several parts is refused with why', () => {
  const geometry = { positions: new Float32Array(9) };
  const slotPart = { name: 'hero', matrix: new Float32Array(16), geometry, materialSlot: 1 };
  assert.match(refusalMessageFor([slotPart])[0], /several parts.*one mesh and one material/);
  const groupPart = { name: 'hero/0/bark', group: 'hero', matrix: new Float32Array(16), geometry };
  assert.match(refusalMessageFor([groupPart])[0], /several parts/);
});

test('the stroke toast clears when undo changes the stroke count', testContext => {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: boxRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const { controller } = studio;
  controller.selectNode('hero');
  const notices = [];
  const panel = createPaintModePanel({
    documentReference: dom.document,
    controller,
    announce: message => notices.push(message),
    builders: {
      createElement: (doc, tag, props = {}, ...children) => {
        const element = doc.createElement(tag);
        for (const [key, value] of Object.entries(props)) {
          if (key === 'attributes') for (const [name, attributeValue] of Object.entries(value)) element.setAttribute(name, String(attributeValue));
          else if (key === 'dataset') Object.assign(element.dataset, value);
          else element[key] = value;
        }
        element.append(...children);
        return element;
      },
      createIcon: doc => doc.createElement('svg'),
    },
  });
  byDataset(panel.element, 'paintMode', 'texture').click();
  panel.sync();
  const result = drag(panel.viewportPaint);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(notices.at(-1), /Painted stroke 1 of 64/);
  panel.sync();
  assert.match(notices.at(-1), /Painted stroke 1/, 'an unchanged count keeps the toast');
  controller.undo();
  panel.sync();
  assert.equal(notices.at(-1), '');
});
