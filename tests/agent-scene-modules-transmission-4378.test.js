// Issue #4378: a GLB whose transmissive (KHR_materials_transmission) shells sit one inside another failed scene_create with
// "WebGL render failed with error 1282". The far back-face layer target was created on its own sampler unit after the units
// were cleared, so its first draw rendered into a texture the liquid program still sampled: a feedback loop, GL_INVALID_OPERATION.
import test from 'node:test';
import assert from 'node:assert/strict';
import { drawGlassBackFaces } from '../src/liquid-renderer.js';

// The sampler units of the liquid program that read the back-face targets (liquid-renderer.js).
const BACK_FACE_UNITS = [5, 11, 12, 14];
const TEXTURE0 = 100000;

/** A WebGL2 stand-in that tracks texture units and framebuffer attachments and records every draw that samples its own target. */
function feedbackRecordingContext() {
  const constants = new Map([['TEXTURE0', TEXTURE0]]);
  const state = { activeUnit: 0, units: new Map(), bound: new Map(), attachments: new Map(), draws: 0, loops: [] };
  const constant = name => {
    if (!constants.has(name)) constants.set(name, constants.size + 1);
    return constants.get(name);
  };
  const bindingFor = target => (target === constant('READ_FRAMEBUFFER') ? 'read' : 'draw');
  const methods = {
    activeTexture: unit => { state.activeUnit = unit - TEXTURE0; },
    bindTexture: (_, texture) => { state.units.set(state.activeUnit, texture); },
    bindFramebuffer: (target, framebuffer) => {
      if (target === constant('FRAMEBUFFER')) state.bound.set('read', framebuffer);
      state.bound.set(bindingFor(target), framebuffer);
    },
    framebufferTexture2D: (target, _attachment, _textureTarget, texture) => {
      const framebuffer = state.bound.get(bindingFor(target));
      if (!state.attachments.has(framebuffer)) state.attachments.set(framebuffer, new Set());
      state.attachments.get(framebuffer).add(texture);
    },
    checkFramebufferStatus: () => constant('FRAMEBUFFER_COMPLETE'),
    getParameter: () => null,
    drawElementsInstanced: () => {
      state.draws++;
      const attached = state.attachments.get(state.bound.get('draw')) ?? new Set();
      for (const unit of BACK_FACE_UNITS) {
        if (state.units.get(unit) && attached.has(state.units.get(unit))) state.loops.push({ draw: state.draws, unit });
      }
    },
  };
  const context = new Proxy({}, { get: (_, name) => {
    if (typeof name !== 'string') return undefined;
    if (methods[name]) return methods[name];
    if (/^[A-Z_0-9]+$/.test(name)) return constant(name);
    return () => ({});
  } });
  return { context, state };
}

const unitBox = { positions: new Float32Array([-0.5, -0.5, -0.5, 0.5, 0.5, 0.5]) };

function closedGlassBatch(minimum, maximum) {
  const size = [0, 1, 2].map(axis => maximum[axis] - minimum[axis]);
  const centre = [0, 1, 2].map(axis => (minimum[axis] + maximum[axis]) / 2);
  const matrix = new Float32Array([size[0], 0, 0, 0, 0, size[1], 0, 0, 0, 0, size[2], 0, ...centre, 1]);
  const layerState = new Float32Array(32);
  layerState[9] = 1;
  layerState[11] = 1;
  return { layerState, parts: [{ geometry: unitBox, matrix, material: {} }], instanceCount: 1, indexCount: 36, vertexArray: {}, opacity: 0.5, alphaMode: 'blend' };
}

function rendererFor(context) {
  return { context, liquidUniforms: new Proxy({}, { get: () => 0 }), reversedDepth: false, multisampleFramebuffer: {}, liquidClipLocations: null };
}

const outer = () => closedGlassBatch([-1, 0, -1], [1, 2, 1]);
const inner = () => closedGlassBatch([-0.3, 0.5, -0.3], [0.3, 1.1, 0.3]);

test('nested transmissive shells never draw a back-face layer into a texture the liquid program samples (#4378)', () => {
  const { context, state } = feedbackRecordingContext();
  const renderer = rendererFor(context);
  const batches = [outer(), inner()];
  const first = drawGlassBackFaces(renderer, batches, 64, 64);
  assert.equal(first.farLayer, true, 'one shell inside another draws the farthest layer too');
  assert.equal(state.draws, 4, 'two shells, two layers');
  assert.deepEqual(state.loops, [], 'the first frame, which builds both targets, samples none of them while drawing into them');
  drawGlassBackFaces(renderer, batches, 64, 64);
  assert.equal(state.draws, 8);
  assert.deepEqual(state.loops, [], 'a later frame with the targets already built has no feedback loop either');
});

test('a single transmissive shell still draws one layer without a feedback loop', () => {
  const { context, state } = feedbackRecordingContext();
  const result = drawGlassBackFaces(rendererFor(context), [outer()], 64, 64);
  assert.equal(result.farLayer, false);
  assert.equal(state.draws, 1);
  assert.deepEqual(state.loops, []);
});

test('after the back faces are drawn every back-face unit holds a texture of the drawn targets, for the glass pass to read', () => {
  const { context, state } = feedbackRecordingContext();
  const renderer = rendererFor(context);
  drawGlassBackFaces(renderer, [outer(), inner()], 64, 64);
  const near = renderer.glassBackFaces;
  const far = renderer.glassBackFarFaces;
  assert.equal(state.units.get(5), near.depthTexture);
  assert.equal(state.units.get(12), near.normalTexture);
  assert.equal(state.units.get(14), far.depthTexture);
  assert.equal(state.units.get(11), far.normalTexture);
});
