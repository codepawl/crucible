import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { meshEditSourceOf } from '../src/agent-mesh.js';
import { markLiveGeometry } from '../src/live-geometry.js';
import { createStudioController } from '../src/studio.js';
import { createSculptBar, createSculptMode } from '../src/studio-sculpt-mode.js';
import { colorToHex, hexToColor } from '../src/studio-sculpt-surface-brushes.js';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

const CAMERA = { eye: [0, 4, 0.01], target: [0, 0, 0], up: [0, 0, -1], fov: 45, near: 0.1, far: 100 };

function sheetRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'clay', color: [1, 1, 1] }],
    geometries: [{ id: 'shape', type: 'mesh', base: { type: 'grid', segments: 12 } }],
    nodes: [{ id: 'hero', geometry: 'shape', material: 'clay' }],
    camera: CAMERA,
  };
}

function mountSheet() {
  const controller = createStudioController({ scene: createAgentScene(sheetRecipe()), viewportWidth: 800, viewportHeight: 600 });
  controller.selectNode('hero');
  const updatePart = (_renderer, part, positions, normals) => {
    part.geometry.positions.set(positions);
    if (normals) part.geometry.normals.set(normals);
    markLiveGeometry(part.geometry);
  };
  const sculptMode = createSculptMode({ controller, announce: () => {}, getRenderer: () => ({}), updatePart });
  sculptMode.enter('hero');
  return { controller, sculptMode };
}

function sculptEdits(controller) {
  return controller.exportRecipe().geometries.find(geometry => geometry.id === 'shape').edits ?? [];
}

function mountBar(testContext, sculptMode) {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const bar = createSculptBar({ documentReference: dom.document, sculptMode });
  bar.sync();
  return bar;
}

test('the sculpt bar lists Clay Thumb, Boundary and Color, and picking one sets the brush', testContext => {
  const { sculptMode } = mountSheet();
  const bar = mountBar(testContext, sculptMode);
  for (const [brushName, label] of [['clayThumb', 'Clay Thumb'], ['boundary', 'Boundary'], ['color', 'Color']]) {
    const chip = byDataset(bar.element, 'sculptBrush', brushName);
    assert.ok(chip, `missing chip for ${brushName}`);
    assert.equal(chip.textContent, label);
    chip.click();
    assert.equal(sculptMode.brush, brushName);
    assert.equal(chip.getAttribute('aria-pressed'), 'true');
  }
});

test('the colour picker shows only for the Color brush and the mode choice only for Boundary', testContext => {
  const { sculptMode } = mountSheet();
  const bar = mountBar(testContext, sculptMode);
  const colorField = byDataset(bar.element, 'sculptSurfaceField', 'color');
  const boundaryField = byDataset(bar.element, 'sculptSurfaceField', 'boundary');
  assert.equal(colorField.hidden, true);
  assert.equal(boundaryField.hidden, true);
  byDataset(bar.element, 'sculptBrush', 'color').click();
  assert.equal(colorField.hidden, false);
  assert.equal(boundaryField.hidden, true);
  byDataset(bar.element, 'sculptBrush', 'boundary').click();
  assert.equal(colorField.hidden, true);
  assert.equal(boundaryField.hidden, false);
  byDataset(bar.element, 'sculptBrush', 'draw').click();
  assert.equal(colorField.hidden, true);
  assert.equal(boundaryField.hidden, true);
});

test('the colour and boundary mode choices reach the stored sculpt stroke', testContext => {
  const { controller, sculptMode } = mountSheet();
  const bar = mountBar(testContext, sculptMode);
  byDataset(bar.element, 'sculptBrush', 'color').click();
  const colorInput = byDataset(bar.element, 'sculptSurfaceColor', 'true');
  colorInput.value = '#1060d0';
  dispatch(colorInput, 'input');
  const center = controller.projectWorldPoint([0, 0, 0]);
  sculptMode.setRadius(0.6);
  sculptMode.setStrength(0.9);
  assert.equal(sculptMode.beginStroke(center.x, center.y), true);
  assert.equal(sculptMode.endStroke(), true);
  const stroke = sculptEdits(controller).at(-1).strokes[0];
  assert.equal(stroke.type, 'color');
  assert.deepEqual(stroke.color, hexToColor('#1060d0'));
  const colors = meshEditSourceOf(controller.scene.parts.find(part => part.name === 'hero').geometry).mesh.attributes.corner.color;
  assert.ok(colors, 'the colour stroke writes the corner colour attribute');
});

test('Boundary and Clay Thumb strokes move the sheet and keep their fields in the recipe', () => {
  const { controller, sculptMode } = mountSheet();
  const heroGeometry = () => controller.scene.parts.find(part => part.name === 'hero').geometry;
  const before = Float32Array.from(heroGeometry().positions);
  sculptMode.setBrush('boundary');
  sculptMode.surfaceBrushes.setBoundaryMode('expand');
  const halfWidth = Math.max(...before.filter((_value, index) => index % 3 === 0));
  sculptMode.setRadius(halfWidth);
  sculptMode.setStrength(0.5);
  const rim = controller.projectWorldPoint([halfWidth * 0.9, 0, 0]);
  assert.equal(sculptMode.beginStroke(rim.x, rim.y), true);
  assert.equal(sculptMode.endStroke(), true);
  assert.equal(sculptEdits(controller).at(-1).strokes[0].mode, 'expand');
  assert.notDeepEqual(Array.from(heroGeometry().positions), Array.from(before));

  sculptMode.setBrush('clayThumb');
  const start = controller.projectWorldPoint([0, 0, 0]);
  const end = controller.projectWorldPoint([0.3, 0.2, 0]);
  assert.equal(sculptMode.beginStroke(start.x, start.y), true);
  assert.equal(sculptMode.moveStroke(end.x, end.y), true);
  assert.equal(sculptMode.endStroke(), true);
  const thumbStroke = sculptEdits(controller).at(-1).strokes[0];
  assert.equal(thumbStroke.type, 'clayThumb');
  assert.equal(thumbStroke.delta.length, 3);
});

test('colour conversion round trips and rejects text that is not #rrggbb', () => {
  assert.equal(colorToHex(hexToColor('#1060d0')), '#1060d0');
  assert.throws(() => hexToColor('blue'), /#rrggbb/);
  const { sculptMode } = mountSheet();
  assert.throws(() => sculptMode.surfaceBrushes.setBoundaryMode('fold'), RangeError);
});

function heroSource(controller) {
  return meshEditSourceOf(controller.scene.parts.find(part => part.name === 'hero').geometry).mesh;
}

for (const [brushName, dragTo] of [['clayThumb', [0.3, 0.2]], ['boundary', null], ['color', null]]) {
  test(`one ${brushName} stroke is one undo step that restores the mesh`, () => {
    const { controller, sculptMode } = mountSheet();
    const meshBefore = heroSource(controller);
    const positionsBefore = Array.from(meshBefore.positions);
    const colorsBefore = meshBefore.attributes.corner.color ? Array.from(meshBefore.attributes.corner.color.data) : null;
    const halfWidth = Math.max(...positionsBefore.filter((_value, index) => index % 3 === 0));
    sculptMode.setBrush(brushName);
    sculptMode.setRadius(halfWidth);
    sculptMode.setStrength(0.8);
    const start = controller.projectWorldPoint(brushName === 'boundary' ? [halfWidth * 0.9, 0, 0] : [0, 0, 0]);
    assert.equal(sculptMode.beginStroke(start.x, start.y), true);
    if (dragTo) {
      const end = controller.projectWorldPoint([dragTo[0], 0, dragTo[1]]);
      assert.equal(sculptMode.moveStroke(end.x, end.y), true);
    } else {
      const next = controller.projectWorldPoint([0.1, 0, 0.1]);
      sculptMode.moveStroke(next.x, next.y);
    }
    assert.equal(sculptMode.endStroke(), true);
    assert.equal(sculptEdits(controller).length, 1, 'the whole stroke is one stored edit');
    assert.equal(controller.undo(), true);
    assert.equal(sculptEdits(controller).length, 0, 'one undo removes the whole stroke');
    const meshAfter = heroSource(controller);
    assert.deepEqual(Array.from(meshAfter.positions), positionsBefore);
    const colorsAfter = meshAfter.attributes.corner.color ? Array.from(meshAfter.attributes.corner.color.data) : null;
    assert.deepEqual(colorsAfter, colorsBefore);
  });
}
