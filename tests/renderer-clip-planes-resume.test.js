// Clip planes added after renderer start rebuild the shadow program without restarting it on ProgramNotReady retries (#3976).
import test from 'node:test';
import assert from 'node:assert/strict';
import { CrucibleRenderer } from '../src/renderer.js';
import { WebGL2GlazeBackend } from '../src/glaze-backend-webgl2.js';
import { ProgramNotReady, setPreparing } from '../src/gl-program.js';
import { CLIP_PLANES_FEATURE } from '../src/clip-planes.js';

const COMPLETION_STATUS = 0x91b1;
const LINK_STATUS = 0x8b82;
const COMPILE_STATUS = 0x8b81;
const ACTIVE_UNIFORMS = 0x8b86;

function fakeGlHarness() {
  const state = {
    depthLinked: false,
    mainLinked: false,
    depthStarts: 0,
    mainStarts: 0,
    deletedPrograms: [],
    nextId: 1,
  };
  const context = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS,
    LINK_STATUS,
    ACTIVE_UNIFORMS,
    getExtension: name => (name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR: COMPLETION_STATUS } : null),
    createShader: type => ({ type, source: '' }),
    shaderSource(shader, source) {
      shader.source = source;
    },
    compileShader() {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader() {},
    createProgram() {
      return { id: state.nextId++, shaders: [], kind: 'unknown' };
    },
    attachShader(program, shader) {
      program.shaders.push(shader);
    },
    linkProgram(program) {
      const vertex = program.shaders.find(shader => shader.type === context.VERTEX_SHADER)?.source ?? '';
      const fragment = program.shaders.find(shader => shader.type === context.FRAGMENT_SHADER)?.source ?? '';
      program.kind = fragment.includes('lightDirection') ? 'main' : 'depth';
      program.hasClipPlanes = vertex.includes('clipPlane') || fragment.includes('clipPlane');
      if (program.kind === 'depth') state.depthStarts += 1;
      else state.mainStarts += 1;
    },
    getProgramParameter(program, parameter) {
      if (parameter === ACTIVE_UNIFORMS) return 0;
      if (parameter === COMPLETION_STATUS) return program.kind === 'depth' ? state.depthLinked : state.mainLinked;
      return true;
    },
    getProgramInfoLog: () => '',
    getUniformLocation: () => null,
    useProgram() {},
    uniform1i() {},
    uniform1f() {},
    deleteProgram(program) {
      state.deletedPrograms.push(program);
    },
  };
  setPreparing(context, true);
  const renderer = Object.create(CrucibleRenderer.prototype);
  renderer.context = context;
  renderer.backend = new WebGL2GlazeBackend(context);
  renderer.shaderFeatures = new Set(['studioLighting']);
  renderer.depthShaderFeatures = new Set(['studioLighting']);
  renderer.viewTransform = 'aces';
  renderer.lookSource = null;
  renderer.program = { id: 0, kind: 'main' };
  renderer.depthProgram = { id: 0, kind: 'depth' };
  return { renderer, state };
}

test('late clipPlanes finishes one shadow program across ProgramNotReady retries and activates the feature', () => {
  const { renderer, state } = fakeGlHarness();

  // First draw: shadow program starts linking and throws ProgramNotReady; feature rolls back so next draw retries.
  assert.throws(() => renderer.requireFeatureNames([CLIP_PLANES_FEATURE]), ProgramNotReady);
  assert.equal(state.depthStarts, 1);
  assert.equal(renderer.shaderFeatures.has(CLIP_PLANES_FEATURE), false);
  assert.equal(renderer.depthShaderFeatures.has(CLIP_PLANES_FEATURE), false);

  // Second draw while shadow still links: reuses the started shadow program instead of compiling another.
  assert.throws(() => renderer.requireFeatureNames([CLIP_PLANES_FEATURE]), ProgramNotReady);
  assert.equal(state.depthStarts, 1, 'shadow program is not restarted on retry');

  // Third draw: shadow finishes, main starts and is still linking.
  state.depthLinked = true;
  assert.throws(() => renderer.requireFeatureNames([CLIP_PLANES_FEATURE]), ProgramNotReady);
  assert.equal(state.depthStarts, 1);
  assert.equal(state.mainStarts, 1);
  assert.equal(renderer.depthShaderFeatures.has(CLIP_PLANES_FEATURE), true);
  assert.equal(renderer.depthProgram.hasClipPlanes, true);
  assert.equal(renderer.shaderFeatures.has(CLIP_PLANES_FEATURE), false);

  // Fourth draw: main finishes without recompiling the already-ready shadow program.
  state.mainLinked = true;
  renderer.requireFeatureNames([CLIP_PLANES_FEATURE]);
  assert.equal(state.depthStarts, 1, 'shadow program is not rebuilt once ready');
  assert.equal(state.mainStarts, 1, 'main program is not restarted on retry');
  assert.equal(renderer.shaderFeatures.has(CLIP_PLANES_FEATURE), true);
  assert.equal(renderer.program.hasClipPlanes, true);
});

test('releasing started programs while a late shadow rebuild is linking deletes the started depth program', () => {
  const { renderer, state } = fakeGlHarness();
  assert.throws(() => renderer.requireFeatureNames([CLIP_PLANES_FEATURE]), ProgramNotReady);
  renderer.backend.releaseStartedPrograms();
  assert.equal(state.deletedPrograms.length, 1);
  assert.equal(state.deletedPrograms[0].kind, 'depth');
  renderer.backend.releaseStartedPrograms();
  assert.equal(state.deletedPrograms.length, 1, 'released started depth program is cleared and not deleted twice');
});
