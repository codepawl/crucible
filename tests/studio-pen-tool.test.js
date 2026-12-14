import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPenCurveOperations, isSamePoint, penPointsOf, spanSamples } from '../src/studio-pen-curve.js';
import { createPenTool } from '../src/studio-pen-tool.js';
import { dispatch, installStudioDom } from './support/studio-dom.mjs';

const BASE_RECIPE = Object.freeze({
  format: 'crucible.scene',
  schemaVersion: 1,
  materials: [{ id: 'clay', color: [0.6, 0.6, 0.6], roughness: 0.7, metallic: 0 }],
  geometries: [],
  nodes: [],
});

function directionOf(from, to) {
  const delta = to.map((value, axis) => value - from[axis]);
  const length = Math.hypot(...delta);
  return delta.map(value => value / length);
}

test('the curve is tangent-continuous through a smooth point: in uses its in handle, out its out handle', () => {
  const points = penPointsOf([{ position: [0, 0, 0] }, { position: [2, 0, 1], dragTo: [3, 0, 2] }, { position: [4, 0, 0] }]);
  const { operations } = buildPenCurveOperations(BASE_RECIPE, { points });
  const [first, middle, last] = operations.find(operation => operation.type === 'add-geometry').geometry.points;
  const [beforeStart, beforeEnd] = spanSamples(first, middle, 1000).slice(-2);
  const [afterStart, afterEnd] = spanSamples(middle, last, 1000).slice(0, 2);
  const incoming = directionOf(beforeStart, beforeEnd);
  const outgoing = directionOf(afterStart, afterEnd);
  const turn = Math.acos(Math.min(1, incoming.reduce((sum, value, axis) => sum + value * outgoing[axis], 0)));
  assert.ok(turn < (3 * Math.PI) / 180, `the path turns ${(turn * 180) / Math.PI} degrees at the smooth point`);
  assert.deepEqual(middle.handleOut.map((value, axis) => value - middle.position[axis]), [1, 0, 1]);
  assert.deepEqual(middle.handleIn.map((value, axis) => value - middle.position[axis]), [-1, 0, -1]);
  assert.deepEqual(first.handleOut, first.position, 'a corner point leaves with no handle of its own');
});

test('a point on top of the one before it is dropped, so snapping cannot make a zero-length span', () => {
  assert.equal(isSamePoint([1, 0, 1], [1.00005, 0, 1]), true);
  assert.equal(isSamePoint([1, 0, 1], [1.01, 0, 1]), false);
  const doubled = penPointsOf([{ position: [0, 0, 0] }, { position: [0, 0, 0] }, { position: [2, 0, 0] }, { position: [2, 0, 0.00001] }]);
  const { operations } = buildPenCurveOperations(BASE_RECIPE, { points: doubled });
  assert.equal(operations.find(operation => operation.type === 'add-geometry').geometry.points.length, 2);
  assert.throws(() => buildPenCurveOperations(BASE_RECIPE, { points: penPointsOf([{ position: [1, 1, 1] }, { position: [1, 1, 1] }]) }), /at least 2 different points/);
});

function mountPen(testContext, controller) {
  const dom = installStudioDom();
  testContext.after(() => dom.uninstall());
  const make = (documentReference, tagName, properties = {}, ...children) => {
    const element = documentReference.createElement(tagName);
    for (const [key, value] of Object.entries(properties)) {
      if (key === 'attributes') Object.entries(value).forEach(([name, attributeValue]) => element.setAttribute(name, String(attributeValue)));
      else if (key === 'dataset') Object.assign(element.dataset, value);
      else element[key] = value;
    }
    element.append(...children);
    return element;
  };
  const root = dom.document.createElement('div');
  const viewportElement = dom.document.createElement('div');
  root.append(viewportElement);
  dom.document.body.append(root);
  const tool = createPenTool({
    controller,
    documentReference: dom.document,
    createElement: make,
    createIconButton: (documentReference, icon, label, properties) => make(documentReference, 'button', { ...properties, attributes: { ...properties?.attributes, 'aria-label': label } }),
    root,
    viewportElement,
    localCoordinates: event => ({ x: event.clientX ?? 0, y: event.clientY ?? 0 }),
    announce: () => {},
  });
  return { dom, tool, root, viewportElement };
}

test('disposing the Pen tool mid-draw frees the keys and the viewport, and drops the draw', t => {
  const controller = {
    history: { position: 0, labels: [] },
    surfaceHitsAt: () => [{ point: [1, 0, 1] }],
    screenRay: () => ({ origin: [0, 5, 0], direction: [0, -1, 0] }),
    interactionSettings: { snapEnabled: false, moveSnapStep: 0.25 },
    worldPointProjector: () => point => ({ x: point[0], y: point[2], visible: true }),
  };
  const { dom, tool, root, viewportElement } = mountPen(t, controller);
  tool.setActive(true);
  const down = dispatch(viewportElement, 'pointerdown', { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
  assert.equal(down.defaultPrevented, true, 'while active the Pen takes the click');
  dispatch(viewportElement, 'pointerup', { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
  assert.equal(dispatch(dom.document, 'keydown', { key: 'Backspace' }).defaultPrevented, true, 'while drawing the Pen takes Backspace');
  tool.dispose();
  assert.equal(root.dataset.penTool, 'off');
  assert.equal(dispatch(dom.document, 'keydown', { key: 'Enter' }).defaultPrevented, false, "after dispose Enter is the page's again");
  assert.equal(dispatch(dom.document, 'keydown', { key: 'Escape' }).defaultPrevented, false);
  assert.equal(dispatch(viewportElement, 'pointerdown', { button: 0, pointerId: 2, clientX: 5, clientY: 5 }).defaultPrevented, false, 'after dispose the viewport click goes on to the page');
});
