import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudio } from '../src/studio.js';
import { nameEditOperations } from '../src/studio-edit-names.js';
import { createPaintModePanel } from '../src/studio-paint-mode.js';
import { attachViewportPaint, createViewportPaint } from '../src/studio-paint-strokes.js';
import { planVertexPaintStroke, planWhiteTint, vertexColorNote, vertexStrokeCount } from '../src/studio-vertex-paint-strokes.js';
import { byDataset, createFakeRenderer, dispatch, FakeNode, installStudioDom } from './support/studio-dom.mjs';

const BRUSH = { radius: 0.5, strength: 0.8, falloff: 'smooth', color: '#ff0000' };
const RED_LINEAR = [1, 0, 0];

function cubeRecipe({ materialColor = [1, 1, 1], extra = {} } = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'mesh', base: { type: 'box', bevel: 0, subdivisions: 4 } }],
    materials: [{ id: 'clay', color: materialColor, roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'hero', label: 'Hero Cube', geometry: 'cube', material: 'clay', translation: [0, 0.5, 0] }],
    camera: { eye: [2, 2, 4], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5, viewTransform: 'aces' },
    ...extra,
  };
}

function mount(testContext, recipe = cubeRecipe(), brush = BRUSH) {
  const dom = installStudioDom();
  const windowNode = new FakeNode(dom.document, 'window');
  dom.document.defaultView = windowNode;
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const { controller } = studio;
  controller.selectNode('hero');
  const messages = [];
  const paint = createViewportPaint({ controller, announce: message => messages.push(message), getBrush: () => brush, isEnabled: () => true, getTarget: () => 'vertex' });
  return { dom, studio, controller, paint, messages, windowNode };
}

function overObject(paint) {
  for (let pixelY = 40; pixelY < 600; pixelY += 40) {
    for (let pixelX = 40; pixelX < 900; pixelX += 40) {
      if (paint.begin(pixelX, pixelY)) return [pixelX, pixelY];
    }
  }
  return null;
}

function diagonalDrag(paint) {
  const [pixelX, pixelY] = overObject(paint);
  paint.move(pixelX + 30, pixelY + 30);
  paint.move(pixelX + 60, pixelY + 60);
  return paint.end();
}

const heroPart = controller => controller.scene.parts.find(part => part.name === 'hero');
const colorsOf = controller => {
  const { colors } = heroPart(controller).geometry;
  return colors ? Float32Array.from(colors) : null;
};
const bytesOf = colors => (colors ? Buffer.from(colors.buffer, colors.byteOffset, colors.byteLength) : null);
const brushEditsOf = controller => controller.exportRecipe().geometries.flatMap(geometry => geometry.edits ?? []).filter(edit => edit.brush);

// The falloff written out on its own: full strength up to the hardness, then a smooth fade to 0 at the radius.
function expectedWeight(brush, position) {
  let distance = Infinity;
  const { points } = brush;
  for (let index = 0; index < points.length; index += 1) {
    const start = points[index];
    const end = points[Math.min(index + 1, points.length - 1)];
    const along = end.map((value, axis) => value - start[axis]);
    const offset = position.map((value, axis) => value - start[axis]);
    const lengthSquared = along.reduce((sum, value) => sum + value * value, 0);
    const share = lengthSquared > 0 ? Math.min(1, Math.max(0, offset.reduce((sum, value, axis) => sum + value * along[axis], 0) / lengthSquared)) : 0;
    distance = Math.min(distance, Math.hypot(...offset.map((value, axis) => value - share * along[axis])));
  }
  if (distance > brush.radius) return 0;
  const reach = distance / brush.radius;
  if (reach <= brush.hardness) return brush.strength;
  const fade = (reach - brush.hardness) / (1 - brush.hardness);
  return brush.strength * (1 - fade * fade * (3 - 2 * fade));
}

function assertColorsMatchBrush(geometry, brush, before = null) {
  const vertexCount = geometry.positions.length / 3;
  let painted = 0;
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const position = [geometry.positions[vertex * 3], geometry.positions[vertex * 3 + 1], geometry.positions[vertex * 3 + 2]];
    const weight = expectedWeight(brush, position);
    if (weight > 0) painted += 1;
    for (let channel = 0; channel < 3; channel += 1) {
      const previous = before ? before[vertex * 3 + channel] : 1;
      const expected = previous + (brush.color[channel] - previous) * weight;
      assert.ok(Math.abs(geometry.colors[vertex * 3 + channel] - expected) < 1e-6, `vertex ${vertex} channel ${channel}: ${geometry.colors[vertex * 3 + channel]} against ${expected}`);
    }
  }
  return painted;
}

test('a stroke across a subdivided plane colours exactly the vertices in the radius with the falloff values', () => {
  const brush = { points: [[-0.2, 0.1, 0], [0.1, 0.1, 0]], radius: 0.35, strength: 0.8, hardness: 0.5, color: [1, 0.25, 0] };
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'ground', type: 'mesh', base: { type: 'plane', segments: 4 }, edits: [{ op: 'subdivide', levels: 1 }, { op: 'vertex_color', brush }] }],
    materials: [{ id: 'plain' }],
    nodes: [{ id: 'ground', geometry: 'ground', material: 'plain' }],
  };
  const { geometry } = createAgentScene(recipe, {}).parts[0];
  const total = geometry.positions.length / 3;
  const painted = assertColorsMatchBrush(geometry, brush);
  assert.ok(painted > 4 && painted < total, `${painted} of ${total} vertices were inside the radius`);
  const fullStrength = [...Array(total).keys()].filter(vertex => expectedWeight(brush, [0, 1, 2].map(axis => geometry.positions[vertex * 3 + axis])) === brush.strength);
  assert.ok(fullStrength.length > 0, 'some vertices sit inside the hardness and take the full strength');
});

test('a brush that names an unknown field or too many points is refused with what to pass', () => {
  const edit = brush => () => createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'ground', type: 'mesh', base: { type: 'plane', segments: 2 }, edits: [{ op: 'vertex_color', brush }] }],
    materials: [{ id: 'plain' }],
    nodes: [{ id: 'ground', geometry: 'ground', material: 'plain' }],
  }, {});
  const valid = { points: [[0, 0, 0]], radius: 0.2, color: [1, 0, 0] };
  assert.throws(edit({ ...valid, spread: 2 }), /brush\.spread.*remove "spread"/);
  assert.throws(edit({ ...valid, points: Array.from({ length: 33 }, () => [0, 0, 0]) }), /1 to 32/);
  assert.throws(edit({ ...valid, radius: 0 }), /brush\.radius/);
  assert.throws(edit({ ...valid, color: [2, 0, 0] }), /brush\.color/);
  assert.throws(() => createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'ground', type: 'mesh', base: { type: 'plane', segments: 2 }, edits: [{ op: 'vertex_color', color: [1, 0, 0], brush: valid }] }],
    materials: [{ id: 'plain' }],
    nodes: [{ id: 'ground', geometry: 'ground', material: 'plain' }],
  }, {}), /only one of color, field, gradient, brush/);
});

test('a diagonal drag on a mesh with no colours creates them white and paints the vertices under the brush', testContext => {
  const { controller, paint, messages } = mount(testContext);
  assert.equal(colorsOf(controller), null, 'the mesh starts with no vertex colors');
  const result = diagonalDrag(paint);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(messages.at(-1), /Painted vertex color stroke 1/);
  const [edit] = brushEditsOf(controller);
  assert.deepEqual(edit.brush.color, RED_LINEAR);
  assert.equal(edit.brush.radius, 0.5);
  assert.equal(edit.brush.strength, 0.8);
  const painted = assertColorsMatchBrush(heroPart(controller).geometry, edit.brush);
  const total = heroPart(controller).geometry.positions.length / 3;
  assert.ok(painted > 0 && painted < total, `${painted} of ${total} vertices painted`);
});

test('each stroke is one undo step, undo restores the colours byte for byte and redo applies them again', testContext => {
  const { controller, paint } = mount(testContext);
  diagonalDrag(paint);
  const afterFirst = colorsOf(controller);
  diagonalDrag(paint);
  const afterSecond = colorsOf(controller);
  assert.notDeepEqual(bytesOf(afterSecond), bytesOf(afterFirst));
  assert.equal(vertexStrokeCount(controller.exportRecipe(), 'hero'), 2);
  controller.undo();
  assert.deepEqual(bytesOf(colorsOf(controller)), bytesOf(afterFirst));
  controller.undo();
  assert.equal(colorsOf(controller), null, 'undoing the first stroke takes the colors away again');
  assert.equal(vertexStrokeCount(controller.exportRecipe(), 'hero'), 0);
  controller.redo();
  assert.deepEqual(bytesOf(colorsOf(controller)), bytesOf(afterFirst));
  controller.redo();
  assert.deepEqual(bytesOf(colorsOf(controller)), bytesOf(afterSecond));
  assert.equal(nameEditOperations([{ type: 'edit-mesh', geometry: 'cube', edits: [{ op: 'vertex_color', brush: { points: [[0, 0, 0]], radius: 1, color: [1, 0, 0] } }] }]), 'Paint stroke');
});

test('the saved recipe reloads to the same colours', testContext => {
  const { controller, paint, studio } = mount(testContext);
  diagonalDrag(paint);
  diagonalDrag(paint);
  const painted = colorsOf(controller);
  const saved = JSON.parse(JSON.stringify(controller.exportRecipe()));
  assert.deepEqual(bytesOf(Float32Array.from(createAgentScene(saved, {}).parts[0].geometry.colors)), bytesOf(painted));
  controller.loadRecipe(saved);
  assert.deepEqual(bytesOf(colorsOf(studio.controller)), bytesOf(painted));
});

test('a mesh other objects share is copied first so only the painted one changes', testContext => {
  const recipe = cubeRecipe();
  recipe.nodes.push({ id: 'twin', geometry: 'cube', material: 'clay', translation: [3, 0.5, 0] });
  const { controller, paint } = mount(testContext, recipe);
  diagonalDrag(paint);
  const after = controller.exportRecipe();
  assert.notEqual(after.nodes.find(node => node.id === 'hero').geometry, 'cube');
  assert.equal(after.nodes.find(node => node.id === 'twin').geometry, 'cube');
  assert.equal(after.geometries.find(geometry => geometry.id === 'cube').edits, undefined);
  const twin = controller.scene.parts.find(part => part.name === 'twin');
  assert.equal(twin.geometry.colors, undefined);
  controller.undo();
  assert.deepEqual(controller.exportRecipe().nodes.map(node => node.geometry), ['cube', 'cube']);
});

function viewportOf(dom) {
  return dom.container.querySelector('.crucible-studio-viewport');
}

function realStrokeEvents(testContext) {
  const mounted = mount(testContext);
  const viewport = viewportOf(mounted.dom);
  assert.ok(viewport, 'the Studio has a viewport to listen on');
  const detach = attachViewportPaint({ viewport, paint: mounted.paint, onChange: () => {} });
  testContext.after(detach);
  const [pixelX, pixelY] = overObject(mounted.paint);
  mounted.paint.cancel();
  return { ...mounted, viewport, pixelX, pixelY };
}

function startDrag({ viewport, pixelX, pixelY }) {
  const down = dispatch(viewport, 'pointerdown', { clientX: pixelX, clientY: pixelY });
  dispatch(viewport, 'pointermove', { clientX: pixelX + 25, clientY: pixelY + 25 });
  return down;
}

test('dispatched pointer events paint one stroke when the drag ends', testContext => {
  const context = realStrokeEvents(testContext);
  const down = startDrag(context);
  assert.equal(down.defaultPrevented, true, 'the viewport does not also select or orbit');
  assert.ok(context.viewport.capturedPointerIds.includes(1), 'the viewport holds the pointer for the drag');
  assert.equal(context.paint.dragging, true);
  dispatch(context.viewport, 'pointerup', { clientX: context.pixelX + 25, clientY: context.pixelY + 25 });
  assert.equal(context.paint.dragging, false);
  assert.equal(vertexStrokeCount(context.controller.exportRecipe(), 'hero'), 1);
  assert.equal(context.controller.canUndo, true);
});

const CANCELS = [
  ['Escape', context => dispatch(context.windowNode, 'keydown', { key: 'Escape' })],
  ['window blur', context => dispatch(context.windowNode, 'blur')],
  ['lost pointer capture', context => dispatch(context.viewport, 'lostpointercapture')],
  ['pointer cancel', context => dispatch(context.viewport, 'pointercancel')],
];

for (const [name, cancel] of CANCELS) {
  test(`${name} during a drag leaves no stroke and nothing to undo`, testContext => {
    const context = realStrokeEvents(testContext);
    startDrag(context);
    assert.equal(context.paint.dragging, true);
    cancel(context);
    assert.equal(context.paint.dragging, false);
    dispatch(context.viewport, 'pointerup', { clientX: context.pixelX + 25, clientY: context.pixelY + 25 });
    assert.equal(vertexStrokeCount(context.controller.exportRecipe(), 'hero'), 0);
    assert.equal(colorsOf(context.controller), null);
    assert.equal(context.controller.canUndo, false);
  });
}

test('an object a stroke cannot reach is refused with why, and the viewport keeps the click', () => {
  const messages = [];
  const parts = [{ name: 'hero', matrix: new Float32Array(16), geometry: { positions: new Float32Array(9) }, morph: { targets: [] } }];
  const controller = { selectedNodeId: 'hero', scene: { parts }, exportRecipe: () => cubeRecipe(), applyImportOperations: () => assert.fail('a refused object must not be edited') };
  const paint = createViewportPaint({ controller, announce: message => messages.push(message), getBrush: () => BRUSH, isEnabled: () => true, getTarget: () => 'vertex' });
  assert.equal(paint.begin(100, 100), false);
  assert.match(messages.at(-1), /skin or shape keys.*before it is rigged/);
  const slot = [{ name: 'hero', matrix: new Float32Array(16), geometry: { positions: new Float32Array(9) }, materialSlot: 1 }];
  controller.scene = { parts: slot };
  assert.equal(paint.begin(100, 100), false);
  assert.match(messages.at(-1), /several parts/);
});

test('a mesh with modifiers, a full edit list or no mesh is refused with what to do', () => {
  const stroke = { points: [[0, 0, 0]], radius: 0.3, strength: 1, hardness: 0.5, color: '#00ff00' };
  const withGeometry = geometry => ({ ...cubeRecipe(), geometries: [{ id: 'cube', ...geometry }] });
  const stacked = planVertexPaintStroke(withGeometry({ type: 'mesh', base: { type: 'box' }, stack: [{ op: 'mirror' }] }), 'hero', stroke);
  assert.equal(stacked.ok, false);
  assert.match(stacked.message, /modifiers.*Apply its modifiers/);
  const full = planVertexPaintStroke(withGeometry({ type: 'mesh', base: { type: 'box' }, edits: Array.from({ length: 256 }, () => ({ op: 'flatten' })) }), 'hero', stroke);
  assert.match(full.message, /256 edits.*Undo an edit/);
  const text = planVertexPaintStroke(withGeometry({ type: 'text' }), 'hero', stroke);
  assert.match(text.message, /no vertices to colour|no vertices to color/);
  assert.match(planVertexPaintStroke(cubeRecipe(), 'missing', stroke).message, /Select an object/);
  const plain = planVertexPaintStroke(withGeometry({ type: 'box', bevel: 0 }), 'hero', stroke);
  assert.equal(plain.ok, true, 'a basic shape becomes a mesh of its own and takes the stroke');
  assert.deepEqual(plain.operations.map(operation => operation.type), ['add-geometry', 'set-node', 'remove-geometry', 'edit-mesh']);
});

function buildPanel(testContext, recipe) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const notices = [];
  const panel = createPaintModePanel({
    documentReference: dom.document,
    controller: studio.controller,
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
  studio.controller.selectNode('hero');
  byDataset(panel.element, 'paintMode', 'texture').click();
  panel.sync();
  return { panel, controller: studio.controller, notices };
}

test('the target switch paints vertex colors, needs no UVs and hides the texture controls', testContext => {
  const { panel, controller, notices } = buildPanel(testContext, cubeRecipe());
  assert.equal(byDataset(panel.element, 'paintTarget', 'texture').getAttribute('aria-pressed'), 'true');
  byDataset(panel.element, 'paintTarget', 'vertex').click();
  assert.equal(byDataset(panel.element, 'paintTarget', 'vertex').getAttribute('aria-pressed'), 'true');
  assert.equal(byDataset(panel.element, 'paintTarget', 'texture').getAttribute('aria-pressed'), 'false');
  assert.equal(panel.getState().paintTarget, 'vertex');
  const result = diagonalDrag(panel.viewportPaint);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(notices.at(-1), /Painted vertex color stroke 1/);
  assert.equal(vertexStrokeCount(controller.exportRecipe(), 'hero'), 1);
  controller.undo();
  panel.sync();
  assert.equal(notices.at(-1), '', 'the stroke toast clears when undo changes the count');
  assert.throws(() => panel.setPaintTarget('both'), /Unknown paint target/);
});

test('a tinted material gets one calm line and a button that sets the tint to white in one undo step', testContext => {
  const recipe = cubeRecipe({ materialColor: [0.2, 0.4, 0.8] });
  const { panel, controller } = buildPanel(testContext, recipe);
  panel.setPaintTarget('vertex');
  const note = byDataset(panel.element, 'paintNote', 'vertex-tint');
  assert.match(note.textContent, /tints vertex colors/);
  assert.match(vertexColorNote(controller.exportRecipe(), 'hero'), /tints vertex colors/);
  byDataset(panel.element, 'paintAction', 'white-tint').click();
  assert.deepEqual(controller.exportRecipe().materials[0].color, [1, 1, 1]);
  assert.equal(vertexColorNote(controller.exportRecipe(), 'hero'), null);
  controller.undo();
  assert.deepEqual(controller.exportRecipe().materials[0].color, [0.2, 0.4, 0.8]);
  const shared = cubeRecipe({ materialColor: [0.2, 0.4, 0.8] });
  shared.nodes.push({ id: 'twin', geometry: 'cube', material: 'clay' });
  const operations = planWhiteTint(shared, 'hero');
  assert.deepEqual(operations.map(operation => operation.type), ['add-material', 'set-node']);
});
