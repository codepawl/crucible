import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { bakePaintMap, readPaintSettings } from '../src/paint-map.js';
import { flattenPaintStrokes, PAINT_PROJECTIONS } from '../src/paint-flatten.js';
import { expandSymmetry, facingFactor, PAINT_BLEND_MODES } from '../src/paint-stroke-modes.js';
import { createStudio } from '../src/studio.js';
import { blendVertexRgb, createPaintModePanel, VERTEX_BLEND_MODES } from '../src/studio-paint-mode.js';
import { paintStrokesOf, strokeFromBrush } from '../src/studio-paint-strokes.js';
import { byDataset, byLabel, createFakeRenderer, dispatch, installStudioDom } from './support/studio-dom.mjs';

const SIDE = 32;

// Two parallel quads in the XY plane separated by 0.04 m: front (+Z normal) maps to u in [0, 0.5], back (-Z normal) to u in [0.5, 1].
const THIN_WALL = {
  positions: Float32Array.from([
    -1, -1, 0.02, 1, -1, 0.02, 1, 1, 0.02, -1, 1, 0.02,
    1, -1, -0.02, -1, -1, -0.02, -1, 1, -0.02, 1, 1, -0.02,
  ]),
  uvs: Float32Array.from([
    0, 0, 0.48, 0, 0.48, 1, 0, 1,
    0.52, 0, 1, 0, 1, 1, 0.52, 1,
  ]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
};

// Two front-facing (+Z) quads at different depths: front at z = 0 (u in [0, 0.48]), recessed at z = -1 (u in [0.52, 1]).
const RECESSED_WALL = {
  positions: Float32Array.from([
    -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0,
    -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1,
  ]),
  uvs: Float32Array.from([
    0, 0, 0.48, 0, 0.48, 1, 0, 1,
    0.52, 0, 1, 0, 1, 1, 0.52, 1,
  ]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
};

// Two side faces of a prism facing +X (u in [0, 0.48]) and -X (u in [0.52, 1]).
const OPPOSING_SIDES = {
  positions: Float32Array.from([
    0.5, -1, 1, 0.5, -1, -1, 0.5, 1, -1, 0.5, 1, 1,
    -0.5, -1, -1, -0.5, -1, 1, -0.5, 1, 1, -0.5, 1, -1,
  ]),
  uvs: Float32Array.from([
    0, 0, 0.48, 0, 0.48, 1, 0, 1,
    0.52, 0, 1, 0, 1, 1, 0.52, 1,
  ]),
  indices: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
};

function texelOf(map, u, v) {
  const column = Math.min(map.width - 1, Math.floor(u * map.width));
  const row = Math.min(map.height - 1, Math.floor(v * map.height));
  const offset = (row * map.width + column) * 4;
  return Array.from(map.data.slice(offset, offset + 4));
}

test('surface and camera projections paint the front of a thin wall without bleeding through to the back', () => {
  const baseStroke = { points: [[0, 0, 0.02]], radius: 0.5, strength: 1, hardness: 1, color: '#ff0000' };
  const spherical = bakePaintMap(THIN_WALL, readPaintSettings({ strokes: [baseStroke], output: 'mask' }), SIDE);
  assert.equal(texelOf(spherical, 0.24, 0.5)[0], 255, '3D brush paints the front');
  assert.equal(texelOf(spherical, 0.76, 0.5)[0], 255, '3D brush bleeds through a thin wall');

  for (const projection of ['surface', 'camera']) {
    const stroke = { ...baseStroke, projection, direction: [0, 0, 1] };
    const baked = bakePaintMap(THIN_WALL, readPaintSettings({ strokes: [stroke], output: 'mask' }), SIDE);
    assert.equal(texelOf(baked, 0.24, 0.5)[0], 255, `${projection} paints the front face`);
    assert.equal(texelOf(baked, 0.76, 0.5)[0], 0, `${projection} keeps the back face clean`);
    const flat = flattenPaintStrokes(THIN_WALL, [stroke], { width: SIDE, height: SIDE });
    assert.deepEqual(texelOf(flat, 0.24, 0.5), [255, 0, 0, 255], `${projection} flattens onto front`);
    assert.deepEqual(texelOf(flat, 0.76, 0.5), [0, 0, 0, 0], `${projection} flattens clean on back`);
  }
});

test('camera projection reaches recessed front-facing surfaces along the view ray while surface projection stays within 3D radius', () => {
  const stroke = { points: [[0, 0, 0]], radius: 0.4, strength: 1, hardness: 1, color: '#00ccff', direction: [0, 0, 1] };
  const surface = bakePaintMap(RECESSED_WALL, readPaintSettings({ strokes: [{ ...stroke, projection: 'surface' }], output: 'mask' }), SIDE);
  assert.equal(texelOf(surface, 0.24, 0.5)[0], 255, 'surface hits front quad');
  assert.equal(texelOf(surface, 0.76, 0.5)[0], 0, 'surface stops before recess 1 m deeper');

  const camera = bakePaintMap(RECESSED_WALL, readPaintSettings({ strokes: [{ ...stroke, projection: 'camera' }], output: 'mask' }), SIDE);
  assert.equal(texelOf(camera, 0.24, 0.5)[0], 255, 'camera hits front quad');
  assert.equal(texelOf(camera, 0.76, 0.5)[0], 255, 'camera projects onto recessed front-facing quad');
  assert.equal(texelOf(camera, 0.96, 0.96)[0], 0, 'camera still respects the brush radius perpendicular to the ray');
});

test('facingFactor culls back faces, fades smoothly across grazing angles and keeps full strength above threshold', () => {
  assert.equal(facingFactor([0, 0, -1], [0, 0, 1]), 0);
  assert.equal(facingFactor([1, 0, 0], [0, 0, 1]), 0);
  assert.ok(Math.abs(facingFactor([Math.sqrt(1 - 0.125 ** 2), 0, 0.125], [0, 0, 1]) - 0.5) < 1e-6);
  assert.equal(facingFactor([0, 0, 1], [0, 0, 1]), 1);
  assert.equal(facingFactor(null, [0, 0, 1]), 1);
});

test('symmetry mirrors the projection direction so mirrored strokes face their mirrored side, and bake matches flatten byte for byte', () => {
  const stroke = {
    points: [[0.5, 0, 0]],
    radius: 0.4,
    strength: 1,
    hardness: 1,
    color: '#ff6600',
    blend: 'multiply',
    symmetry: ['x'],
    projection: 'surface',
    direction: [1, 0, 0],
  };
  const baked = bakePaintMap(OPPOSING_SIDES, readPaintSettings({ strokes: [stroke], output: 'color', base: '#cccccc' }), SIDE);
  const flat = flattenPaintStrokes(OPPOSING_SIDES, [stroke], { width: SIDE, height: SIDE, base: '#cccccc' });
  assert.deepEqual(baked.data, flat.data);
  const plusX = texelOf(flat, 0.24, 0.5);
  const minusX = texelOf(flat, 0.76, 0.5);
  assert.deepEqual(plusX, minusX, 'mirrored side takes the same colour as the painted side');
  assert.ok(plusX[0] > 180 && plusX[2] === 0, `expected orange multiplied over grey, got ${plusX}`);

  const angledOnPlane = { points: [[0, 0, 0]], radius: 0.2, projection: 'surface', direction: [1, 0, 1], symmetry: ['x'] };
  assert.equal(expandSymmetry(angledOnPlane).length, 2, 'angled direction on mirror plane keeps both sides');
  const centeredOnPlane = { points: [[0, 0, 0]], radius: 0.2, projection: 'surface', direction: [0, 0, 1], symmetry: ['x'] };
  assert.equal(expandSymmetry(centeredOnPlane).length, 1, 'symmetric direction on mirror plane draws once');
});

test('projection boundary errors name valid modes and direction requirements', () => {
  const base = { points: [[0, 0, 0]], radius: 0.3, color: '#ff0000' };
  assert.throws(() => readPaintSettings({ strokes: [{ ...base, projection: 'planar', direction: [0, 0, 1] }] }), /3d, surface, camera/);
  assert.throws(() => readPaintSettings({ strokes: [{ ...base, projection: 'surface' }] }), /needs a non-zero direction/);
  assert.throws(() => readPaintSettings({ strokes: [{ ...base, projection: 'camera', direction: [0, 0, 0] }] }), /non-zero/);
  assert.throws(() => readPaintSettings({ strokes: [{ ...base, direction: [0, 0, 1] }] }), /only used when projection/);
  assert.throws(() => readPaintSettings({ strokes: [{ ...base, projection: '3d', direction: [0, 0, 1] }] }), /only used when projection/);
});

function vertexScene(edits) {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 2 }, edits }],
    materials: [{ id: 'plain' }],
    nodes: [{ id: 'hero', geometry: 'cube', material: 'plain' }],
  };
  return createAgentScene(recipe, {}).parts[0].geometry;
}

const KNOWN_VERTEX_BLENDS = {
  normal: [1, 0, 0],
  multiply: [0.5, 0, 0],
  screen: [1, 0.5, 0.5],
  overlay: [1, 0, 0],
  add: [1, 0.5, 0.5],
  subtract: [0, 0.5, 0.5],
  darken: [0.5, 0, 0],
  lighten: [1, 0.5, 0.5],
  erase: [1, 1, 1],
};

test('vertex_color brush applies every blend mode over an existing base colour', () => {
  for (const mode of PAINT_BLEND_MODES) {
    const geometry = vertexScene([
      { op: 'vertex_color', color: [0.5, 0.5, 0.5] },
      { op: 'vertex_color', brush: { points: [[0, 0, 0]], radius: 5, strength: 1, hardness: 1, color: [1, 0, 0], blend: mode } },
    ]);
    for (let channel = 0; channel < 3; channel += 1) {
      assert.ok(
        Math.abs(geometry.colors[channel] - KNOWN_VERTEX_BLENDS[mode][channel]) < 1e-5,
        `vertex blend ${mode} channel ${channel}: got ${geometry.colors[channel]}, expected ${KNOWN_VERTEX_BLENDS[mode][channel]}`,
      );
    }
  }
});

test('vertex_color brush mirrors strokes across symmetry axes and respects surface and camera projection', () => {
  const mirrored = vertexScene([
    { op: 'vertex_color', brush: { points: [[0.5, 0, 0]], radius: 0.25, strength: 1, hardness: 1, color: [0, 0, 1], symmetry: ['x'] } },
  ]);
  let plusXPainted = 0;
  let minusXPainted = 0;
  for (let vertex = 0; vertex < mirrored.positions.length / 3; vertex += 1) {
    const x = mirrored.positions[vertex * 3];
    const isBlue = mirrored.colors[vertex * 3] < 0.1 && mirrored.colors[vertex * 3 + 2] > 0.9;
    if (x > 0.4 && isBlue) plusXPainted += 1;
    if (x < -0.4 && isBlue) minusXPainted += 1;
  }
  assert.ok(plusXPainted > 0 && plusXPainted === minusXPainted, `expected symmetric vertex counts, got +X=${plusXPainted}, -X=${minusXPainted}`);

  const surfaceProjected = vertexScene([
    { op: 'vertex_color', brush: { points: [[0, 0, 0.5]], radius: 2, strength: 1, hardness: 1, color: [1, 0, 0], projection: 'surface', direction: [0, 0, 1] } },
  ]);
  let frontRed = 0;
  let backUntouched = 0;
  let backPainted = 0;
  for (let index = 0; index < surfaceProjected.indices.length; index += 3) {
    const firstVertex = surfaceProjected.indices[index];
    const secondVertex = surfaceProjected.indices[index + 1];
    const thirdVertex = surfaceProjected.indices[index + 2];
    const faceCenterZ = (
      surfaceProjected.positions[firstVertex * 3 + 2]
      + surfaceProjected.positions[secondVertex * 3 + 2]
      + surfaceProjected.positions[thirdVertex * 3 + 2]
    ) / 3;
    const red = surfaceProjected.colors[firstVertex * 3];
    const green = surfaceProjected.colors[firstVertex * 3 + 1];
    if (faceCenterZ > 0.45 && red > 0.9 && green < 0.1) frontRed += 1;
    if (faceCenterZ < -0.45) {
      if (red > 0.9 && green > 0.9) backUntouched += 1;
      else backPainted += 1;
    }
  }
  assert.ok(frontRed > 0, 'front face corners are painted');
  assert.ok(backUntouched > 0 && backPainted === 0, `back face stays white (untouched=${backUntouched}, painted=${backPainted})`);
});

test('vertex_color brush rejects bad blend, symmetry and projection fields with helpful errors', () => {
  assert.throws(() => vertexScene([{ op: 'vertex_color', brush: { points: [[0, 0, 0]], radius: 0.3, color: [1, 0, 0], blend: 'dodge' } }]), /normal, multiply/);
  assert.throws(() => vertexScene([{ op: 'vertex_color', brush: { points: [[0, 0, 0]], radius: 0.3, color: [1, 0, 0], symmetry: ['w'] } }]), /distinct axes/);
  assert.throws(() => vertexScene([{ op: 'vertex_color', brush: { points: [[0, 0, 0]], radius: 0.3, color: [1, 0, 0], projection: 'surface' } }]), /needs a non-zero direction/);
  assert.throws(() => vertexScene([{ op: 'vertex_color', brush: { points: [[0, 0, 0]], radius: 0.3, color: [1, 0, 0], projection: 'box', direction: [0, 0, 1] } }]), /3d, surface, camera/);
});

function boxRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 2 }, edits: [{ op: 'uv_project', mode: 'cube' }] }],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'hero', label: 'Hero Cube', geometry: 'cube', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
  };
}

function dragOverObject(paint) {
  for (let pixelY = 40; pixelY < 600; pixelY += 40) {
    for (let pixelX = 40; pixelX < 900; pixelX += 40) {
      if (!paint.begin(pixelX, pixelY)) continue;
      paint.move(pixelX + 6, pixelY + 6);
      return paint.end();
    }
  }
  return null;
}

test('Studio Paint tab keeps Blend, Mirror and Project controls active for both Texture and Vertex colors and stores projection on drags', testContext => {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: boxRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const { controller } = studio;
  controller.selectNode('hero');
  const panel = createPaintModePanel({
    documentReference: dom.document,
    controller,
    announce: () => {},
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

  const projectionSelect = byLabel(panel.element, 'Stroke projection');
  assert.deepEqual(Array.from(projectionSelect.children).map(option => option.value), [...PAINT_PROJECTIONS]);
  projectionSelect.value = 'camera';
  dispatch(projectionSelect, 'change');
  byDataset(panel.element, 'paintStrokeSymmetry', 'x').click();
  const blendSelect = byLabel(panel.element, 'Stroke blend mode');
  blendSelect.value = 'multiply';
  dispatch(blendSelect, 'change');

  assert.equal(dragOverObject(panel.viewportPaint).ok, true);
  const [texStroke] = paintStrokesOf(controller.exportRecipe(), 'hero');
  assert.equal(texStroke.projection, 'camera');
  assert.equal(texStroke.blend, 'multiply');
  assert.deepEqual(texStroke.symmetry, ['x']);
  assert.equal(texStroke.direction.length, 3);
  assert.ok(Math.abs(Math.hypot(...texStroke.direction) - 1) < 1e-3, 'stored direction is unit length');

  // Switch to Vertex colors: Blend, Mirror and Project controls stay visible and apply to vertex strokes too.
  byDataset(panel.element, 'paintTarget', 'vertex').click();
  assert.equal(projectionSelect.closest('[hidden]'), null, 'Projection stays visible for Vertex colors');
  projectionSelect.value = 'surface';
  dispatch(projectionSelect, 'change');

  assert.equal(dragOverObject(panel.viewportPaint).ok, true);
  const vertexBrush = controller.exportRecipe().geometries[0].edits.at(-1).brush;
  assert.equal(vertexBrush.projection, 'surface');
  assert.equal(vertexBrush.blend, 'multiply');
  assert.deepEqual(vertexBrush.symmetry, ['x']);
  assert.equal(vertexBrush.direction.length, 3);
  controller.undo();
  assert.equal(controller.exportRecipe().geometries[0].edits.filter(edit => edit.brush).length, 0);
  controller.redo();
  assert.deepEqual(controller.exportRecipe().geometries[0].edits.at(-1).brush, vertexBrush);

  // Plain 3D brush stores neither projection nor direction.
  const plain = strokeFromBrush([[0, 0, 0]], { radius: 0.2, strength: 1, falloff: 'smooth', color: '#ffffff', projection: '3d', direction: [0, 0, 1] });
  assert.equal('projection' in plain, false);
  assert.equal('direction' in plain, false);

  // Vertex Paint tab Fill Color supports all eight blend modes cleanly.
  assert.equal(VERTEX_BLEND_MODES.length, 8);
  assert.deepEqual(blendVertexRgb([0.5, 0.5, 0.5], '#ffffff', 'screen', 1, 1), [1, 1, 1]);
  assert.deepEqual(blendVertexRgb([0.5, 0.5, 0.5], '#ffffff', 'subtract', 1, 1), [0, 0, 0]);
  assert.deepEqual(blendVertexRgb([0.5, 0.25, 0.75], '#808080', 'darken', 1, 1).every(v => v <= 0.5), true);
  assert.deepEqual(blendVertexRgb([0.5, 0.25, 0.75], '#808080', 'lighten', 1, 1).every(v => v >= 0.21), true);
});
