import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat3, mat4, vec3 } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio-controller.js';
import { createSimRigPanel } from '../src/studio-sim-rig-panel.js';
import { createGroomBrush } from '../src/studio-groom-brush.js';
import { ringPixelRadius } from '../src/studio-groom-cursor.js';
import {
  addGroomDabPoint,
  createGroomDrag,
  GROOM_BRUSH_KINDS,
  GROOM_STROKE_CAP,
  groomRoom,
  groomStrokesOf,
  pickGroomCentre,
  addStrandsPerDab,
  planGroomCommit,
  surfaceAreaOf,
  thinDabs,
} from '../src/studio-groom-strokes.js';
import { createStudio } from '../src/studio.js';
import { createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

const HEAD_SCALE = 0.5;
const HEAD_LIFT = 1;

function hairRecipe(groom) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'head', type: 'sphere', segments: 12, rings: 8 }, { id: 'strands', type: 'box' }],
    materials: [{ id: 'fur', color: [0.3, 0.2, 0.1] }],
    nodes: [
      { id: 'head', geometry: 'head', material: 'fur', translation: [0, HEAD_LIFT, 0], scale: [HEAD_SCALE, HEAD_SCALE, HEAD_SCALE] },
      { id: 'fur', geometry: 'strands', material: 'fur' },
    ],
    particles: { systems: [{ type: 'hair', node: 'fur', surface: 'head', seed: 5, count: 60, length: 0.2, segments: 4, droop: 1, ...(groom && { groom }) }] },
    camera: { eye: [0, 1.4, 3], target: [0, HEAD_LIFT, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  };
}

function mount(testContext, recipe = hairRecipe()) {
  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const { controller } = studio;
  controller.selectNode('fur');
  const messages = [];
  const brush = createGroomBrush({ controller, announce: message => messages.push(message) });
  brush.state.armed = true;
  return { controller, brush, messages };
}

function overHair(brush) {
  for (let pixelY = 260; pixelY < 340; pixelY += 10) {
    for (let pixelX = 400; pixelX < 450; pixelX += 10) {
      if (brush.begin(pixelX, pixelY)) return [pixelX, pixelY];
    }
  }
  return null;
}

function dragAcross(brush, stepX) {
  const [pixelX, pixelY] = overHair(brush);
  for (let step = 1; step <= 6; step += 1) brush.move(pixelX + step * stepX, pixelY);
  return brush.end();
}

const groomOf = controller => controller.exportRecipe().particles.systems[0].groom ?? [];

test('Studio holds the hair strands as a part of the selected hair node', testContext => {
  const { controller } = mount(testContext);
  const part = controller.scene.parts.find(candidate => candidate.name === 'fur');
  assert.ok(part.geometry.positions.length >= 60 * 5 * 3 * 3);
  assert.equal(controller.selectedNodeId, 'fur');
});

test('a comb drag becomes one set-particles edit that undo and redo take whole', testContext => {
  const { controller, brush, messages } = mount(testContext);
  brush.state.kind = 'comb';
  const result = dragAcross(brush, 8);
  assert.equal(result.ok, true, JSON.stringify(result));
  const strokes = groomOf(controller);
  assert.ok(strokes.length >= 1 && strokes.length <= GROOM_STROKE_CAP);
  assert.ok(strokes.every(stroke => stroke.type === 'comb' && stroke.direction.length === 3));
  assert.match(messages.at(-1), /Groomed/);
  controller.undo();
  assert.deepEqual(groomOf(controller), []);
  controller.redo();
  assert.deepEqual(groomOf(controller), strokes);
});

test('every brush kind commits strokes the scene accepts and the strands move', testContext => {
  for (const kind of GROOM_BRUSH_KINDS) {
    const { controller, brush } = mount(testContext);
    brush.state.kind = kind;
    brush.state.radius = 0.06;
    brush.state.strength = 1;
    assert.equal(dragAcross(brush, 8).ok, true, kind);
    assert.ok(groomOf(controller).every(stroke => stroke.type === kind), kind);
    assert.equal('direction' in groomOf(controller)[0], kind === 'comb' || kind === 'slide', kind);
    if (kind === 'add') assert.ok(groomOf(controller).every((stroke, index) => Number.isInteger(stroke.count) && stroke.count >= 1 && stroke.count <= 64 && stroke.seed === index + 1), 'add strokes carry a count and a seed that follows the stored strokes');
    const grown = createAgentScene(controller.exportRecipe()).parts.find(part => part.name === 'fur');
    const plain = createAgentScene(hairRecipe()).parts.find(part => part.name === 'fur');
    assert.notDeepEqual(Array.from(grown.geometry.positions), Array.from(plain.geometry.positions), kind);
  }
});

test('the brush stays out of the way when it is off or the selection grows no hair', testContext => {
  const { controller, brush } = mount(testContext);
  brush.state.armed = false;
  assert.equal(overHair(brush), null);
  brush.state.armed = true;
  controller.selectNode('head');
  assert.equal(overHair(brush), null);
});

test('a full groom list refuses the stroke and says why', testContext => {
  const full = Array.from({ length: GROOM_STROKE_CAP }, () => ({ type: 'cut', center: [0, 0, 0], radius: 0.1, strength: 0.5, falloff: 'smooth' }));
  const { brush, messages } = mount(testContext, hairRecipe(full));
  assert.equal(brush.begin(450, 300), false);
  assert.match(messages.at(-1), new RegExp(`Hair has ${GROOM_STROKE_CAP} of ${GROOM_STROKE_CAP} groom strokes.*Undo some`));
});

test('a drag with more dabs than room is thinned to fit and keeps both ends', () => {
  const dabs = Array.from({ length: 100 }, (_, index) => ({ centre: [index, 0, 0] }));
  const kept = thinDabs(dabs, 5);
  assert.equal(kept.length, 5);
  assert.deepEqual([kept[0].centre[0], kept.at(-1).centre[0]], [0, 99]);
  assert.deepEqual(thinDabs(dabs, 0), []);
  const recipe = hairRecipe(Array.from({ length: GROOM_STROKE_CAP - 3 }, () => ({ type: 'cut', center: [0, 0, 0], radius: 0.1, strength: 0.5, falloff: 'smooth' })));
  assert.equal(groomRoom(recipe, 'fur'), 3);
  const strokes = Array.from({ length: 10 }, () => ({ type: 'cut', center: [0, 0, 0], radius: 0.1, strength: 0.5, falloff: 'smooth' }));
  const plan = planGroomCommit(recipe, 'fur', strokes);
  assert.equal(plan.strokeCount, 3);
  assert.equal(plan.operations[0].particles.systems[0].groom.length, GROOM_STROKE_CAP);
  assert.equal(groomRoom(recipe, 'head'), null);
});

test('world dabs are stored in the surface space of a scaled, lifted head', () => {
  const matrix = [HEAD_SCALE, 0, 0, 0, 0, HEAD_SCALE, 0, 0, 0, 0, HEAD_SCALE, 0, 0, HEAD_LIFT, 0, 1];
  const drag = createGroomDrag();
  addGroomDabPoint(drag, [0, 2, 0], 0.2);
  addGroomDabPoint(drag, [0.5, 2, 0], 0.2);
  const [first] = groomStrokesOf(drag.dabs, { kind: 'comb', radius: 0.25, strength: 0.5, falloff: 'smooth' }, matrix);
  assert.deepEqual(first.center, [0, 2, 0]);
  assert.equal(first.radius, 0.5);
  assert.deepEqual(first.direction, [1, 0, 0]);
  const lone = groomStrokesOf([{ centre: [0, 2, 0] }], { kind: 'comb', radius: 0.25, strength: 0.5, falloff: 'smooth' }, matrix);
  assert.deepEqual(lone, [], 'a comb click has no direction to comb toward');
  assert.throws(() => groomStrokesOf(drag.dabs, { kind: 'cut', radius: 1, strength: 1, falloff: 'smooth' }, new Array(16).fill(0)), /non-zero scale/);
});

test('a ray picks the strand point nearest the eye, then the scalp, then nothing', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const hair = { geometry: { positions: new Float32Array([0, 0, -1, 0.01, 0, -3, 4, 0, -1]) }, matrix: identity };
  const ray = { origin: [0, 0, 0], direction: [0, 0, -1] };
  assert.deepEqual(pickGroomCentre({ ray, hair, scalp: null, radius: 0.1 }), [0, 0, -1]);
  const scalp = { geometry: { positions: new Float32Array([-1, -1, -0.5, 1, -1, -0.5, 0, 1, -0.5]) }, matrix: identity };
  assert.deepEqual(pickGroomCentre({ ray, hair: { ...hair, geometry: { positions: new Float32Array([0, 0, -3]) } }, scalp, radius: 0.1 }), [0, 0, -0.5]);
  assert.equal(pickGroomCentre({ ray: { origin: [9, 9, 0], direction: [0, 0, -1] }, hair, scalp: null, radius: 0.1 }), null);
});

function findByLabel(root, label) {
  const found = [];
  const walk = node => {
    if (node.getAttribute?.('aria-label') === label || node.textContent === label) found.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  return found[0] ?? null;
}

test('the hair card offers the brush, its kind, radius and strength, and the toggle arms it', async testContext => {
  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(hairRecipe()), viewportWidth: 800, viewportHeight: 600 });
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });
  const builders = {
    createElement(doc, tagName, options = {}, ...children) {
      const element = doc.createElement(tagName);
      for (const [key, value] of Object.entries(options)) {
        if (key === 'attributes') Object.entries(value).forEach(([name, attribute]) => element.setAttribute(name, attribute));
        else element[key] = value;
      }
      element.append(...children);
      return element;
    },
  };
  const panel = createSimRigPanel({ documentReference: dom.document, controller, announce: () => {}, builders });
  dom.container.append(panel.element);
  controller.selectNode('fur');
  panel.sync();
  // The brush modules load on the first hair card; warm and let their promises settle.
  await Promise.all([import('../src/studio-groom-brush.js'), import('../src/studio-groom-controls.js')]);
  for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
  const toggle = [...panel.element.querySelectorAll('button')].find(button => /Groom hair/.test(button.textContent));
  assert.ok(toggle, 'a hair card shows the groom toggle');
  assert.equal(findByLabel(panel.element, 'Groom brush'), null, 'the kind menu waits for the toggle');
  toggle.click();
  assert.deepEqual(['Groom brush', 'Radius', 'Strength'].map(label => Boolean(findByLabel(panel.element, label))), [true, true, true]);
  controller.selectNode('head');
  panel.sync();
  assert.equal([...panel.element.querySelectorAll('button')].some(button => /Groom/.test(button.textContent)), false, 'a node without hair has no groom toggle');
});

test('a drag thinned to the room left says how many strokes are used and what to do', testContext => {
  const used = Array.from({ length: GROOM_STROKE_CAP - 2 }, () => ({ type: 'cut', center: [0, 0, 0], radius: 0.1, strength: 0.5, falloff: 'smooth' }));
  const { controller, brush, messages } = mount(testContext, hairRecipe(used));
  brush.state.radius = 0.05;
  brush.state.kind = 'cut';
  const [pixelX, pixelY] = overHair(brush);
  for (let step = 1; step <= 40; step += 1) brush.move(pixelX + step * 2, pixelY);
  brush.end();
  assert.equal(groomOf(controller).length, GROOM_STROKE_CAP);
  assert.match(messages.at(-1), new RegExp(`Hair has ${GROOM_STROKE_CAP} of ${GROOM_STROKE_CAP} groom strokes\\. This drag was thinned to fit the last 2\\. Undo some groom strokes`));
});

test('the ring radius follows the brush radius on screen', testContext => {
  const { controller } = mount(testContext);
  const near = ringPixelRadius(controller, [0, 1, 0], 0.1);
  const wide = ringPixelRadius(controller, [0, 1, 0], 0.4);
  assert.ok(near > 0 && wide > near * 3.5 && wide < near * 4.5, `${near} ${wide}`);
});

function transformedMatrix() {
  const matrix = mat4.create();
  mat4.translate(matrix, matrix, [1, 2, 3]);
  mat4.rotateY(matrix, matrix, Math.PI / 2);
  mat4.scale(matrix, matrix, [2, 1, 1]);
  return matrix;
}

test('world dabs convert to the space of a rotated, non-uniformly scaled hair surface', () => {
  const matrix = transformedMatrix();
  const local = [0.5, -0.25, 0.75];
  const world = vec3.transformMat4(vec3.create(), local, matrix);
  const localDirection = [0, 0, 1];
  const linear = mat3.fromMat4(mat3.create(), matrix);
  const worldDirection = vec3.normalize(vec3.create(), vec3.transformMat3(vec3.create(), localDirection, linear));
  const [stroke] = groomStrokesOf([{ centre: [...world], direction: [...worldDirection] }], { kind: 'comb', radius: 0.6, strength: 1, falloff: 'smooth' }, matrix);
  stroke.center.forEach((value, axis) => assert.ok(Math.abs(value - local[axis]) < 1e-3, `centre ${axis}`));
  stroke.direction.forEach((value, axis) => assert.ok(Math.abs(value - localDirection[axis]) < 1e-3, `direction ${axis}`));
  assert.ok(Math.abs(stroke.radius - 0.6 / Math.cbrt(2)) < 1e-3, `radius ${stroke.radius}`);
});

test('two opposite combing drags store opposite directions', testContext => {
  const { controller, brush } = mount(testContext);
  brush.state.radius = 0.1;
  const [startX, startY] = overHair(brush);
  for (let step = 1; step <= 6; step += 1) brush.move(startX + step * 8, startY);
  brush.end();
  assert.equal(brush.begin(startX + 48, startY), true);
  for (let step = 1; step <= 6; step += 1) brush.move(startX + 48 - step * 8, startY);
  brush.end();
  const [forward, backward] = [groomOf(controller)[0], groomOf(controller).at(-1)];
  const dot = forward.direction.reduce((sum, value, axis) => sum + value * backward.direction[axis], 0);
  assert.ok(dot < 0, `directions ${forward.direction} and ${backward.direction}`);
  assert.ok(forward.direction[0] > 0 && backward.direction[0] < 0);
  assert.ok(dot < 0);
});

test('the brush listeners leave the window with the brush, and it turns off when its card is not shown', testContext => {
  const { controller } = mount(testContext);
  const net = new Map();
  const windowStub = {
    addEventListener: type => net.set(type, (net.get(type) ?? 0) + 1),
    removeEventListener: type => net.set(type, (net.get(type) ?? 0) - 1),
  };
  const viewportStub = {
    ownerDocument: { createElement: tag => globalThis.document.createElement(tag), defaultView: windowStub },
    addEventListener() {},
    removeEventListener() {},
    append() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  };
  const element = { closest: () => ({ querySelector: () => viewportStub }) };
  let cardShown = true;
  const brush = createGroomBrush({ controller, isActive: () => cardShown });
  brush.state.armed = true;
  brush.attach(element);
  assert.ok(net.get('keydown') > 0, 'attaching listens on the window');
  brush.dispose();
  assert.deepEqual([...net.values()].filter(count => count !== 0), [], 'every window listener is removed');
  brush.attach(element);
  assert.ok(net.get('keydown') > 0);
  cardShown = false;
  assert.equal(brush.begin(450, 300), false);
  assert.equal(brush.state.armed, false, 'a hidden card turns the brush off');
  assert.deepEqual([...net.values()].filter(count => count !== 0), [], 'turning off removes the listeners');
});

test('an add drag previews the grown strands by swapping the hair part and puts the first one back on cancel', async testContext => {
  const { controller } = mount(testContext);
  const original = controller.scene.parts.find(part => part.name === 'fur');
  const shown = [];
  const renderer = { partLocations: new Map([[original, {}]]), groundPart: null };
  renderer.replaceParts = parts => {
    shown.push(parts.map(part => part.geometry.positions.length));
    renderer.partLocations = new Map(parts.map(part => [part, {}]));
  };
  let clock = 0;
  const brush = createGroomBrush({ controller, getRenderer: () => renderer, now: () => (clock += 100) });
  brush.state.armed = true;
  brush.state.kind = 'add';
  brush.state.radius = 0.1;
  brush.state.strength = 1;
  const [pixelX, pixelY] = overHair(brush);
  await import('../src/agent-scene.js');
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  for (let step = 1; step <= 4; step += 1) brush.move(pixelX + step * 6, pixelY);
  assert.ok(shown.length > 0 && shown.at(-1)[0] > original.geometry.positions.length, 'the preview part has more vertices than the plain hair');
  brush.cancel();
  assert.equal(shown.at(-1)[0], original.geometry.positions.length, 'cancel puts the plain hair part back');
});

test('an add dab grows as many strands as the hair around it, within the bounds', () => {
  const unitSquare = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]) };
  assert.ok(Math.abs(surfaceAreaOf(unitSquare, mat4.create()) - 1) < 1e-9);
  assert.equal(addStrandsPerDab({ strandCount: 300, surfaceArea: 1, radius: 0.1 }), 3);
  assert.equal(addStrandsPerDab({ strandCount: 100000, surfaceArea: 1, radius: 0.5 }), 64);
  assert.equal(addStrandsPerDab({ strandCount: 1, surfaceArea: 100, radius: 0.01 }), 1);
});
