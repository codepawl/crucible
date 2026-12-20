import test from 'node:test';
import assert from 'node:assert/strict';
import { mat4 } from 'gl-matrix';
import { ProgramNotReady, setPreparing } from '../src/gl-program.js';
import { installUserPasses } from '../src/user-pass.js';

// Post passes share a pool of targets (#4379): a pass reads only the output before it, so 8 passes at 4K hold two full-size
// targets (about 66 MB) instead of eight (about 265 MB), and the renderer's memory budget counts them.

const passNamed = (name, extra = {}) => ({ name, fragment: 'vec4 userPass(vec2 uv) { return texture(sceneColor, uv); }', ...extra });

// A WebGL2 stand-in that hands out a distinct object per texture and framebuffer, and records what each draw reads and writes.
function trackingContext() {
  const state = { compiling: false, framebuffers: 0, textures: 0, attached: new Map(), boundFramebuffer: null, activeUnit: 0, units: new Map(), draws: [] };
  const methods = {
    getExtension: name => name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR: 2 } : null,
    getProgramParameter: (_program, field) => field !== 2 || !state.compiling,
    createTexture: () => ({ texture: ++state.textures }),
    createFramebuffer: () => ({ framebuffer: ++state.framebuffers }),
    deleteFramebuffer: () => { state.framebuffers -= 1; },
    deleteTexture: () => { state.textures -= 1; },
    bindFramebuffer: (_target, framebuffer) => { state.boundFramebuffer = framebuffer; },
    framebufferTexture2D: (_target, _attachment, _textureTarget, texture) => { state.attached.set(state.boundFramebuffer, texture); },
    activeTexture: unit => { state.activeUnit = unit; },
    bindTexture: (_target, texture) => { state.units.set(state.activeUnit, texture); },
    drawArrays: () => {
      state.draws.push({ writes: state.attached.get(state.boundFramebuffer) ?? null, reads: state.units.get(1) ?? null });
    },
    checkFramebufferStatus: () => 1,
  };
  const context = new Proxy({}, {
    get(_target, name) {
      if (typeof name === 'symbol') return undefined;
      // Constants: TEXTURE0 is 0 so activeTexture(TEXTURE0 + unit) stores the unit itself, plus one so unit 0 reads as 1.
      if (name === 'TEXTURE0') return 1;
      if (/^[A-Z0-9_]+$/.test(name)) return 1;
      return methods[name] ?? (() => true);
    },
  });
  return { context, state };
}

function rendererWith(passes, { width = 16, height = 9 } = {}) {
  const { context, state } = trackingContext();
  const renderer = {
    context, canvas: { width, height }, postStages: [], depthTexture: 'depth', whiteTexture: 'white', textureBytes: 4,
    inverseViewProjection: mat4.create(), resolveFrame() {}, benchmark: false,
  };
  installUserPasses(renderer);
  renderer.userPasses.set(passes);
  return { renderer, state };
}

test('a pending user pass link reaches prepareFrame and can finish on the next draw', () => {
  const { renderer, state } = rendererWith([passNamed('mist')]);
  setPreparing(renderer.context, true);
  try {
    state.compiling = true;
    assert.throws(() => renderer.resolveFrame({ time: 0 }), ProgramNotReady);
    state.compiling = false;
    renderer.resolveFrame({ time: 0 });
    assert.ok(state.draws.length > 0);
  } finally {
    setPreparing(renderer.context, false);
    renderer.postStages.find(stage => stage.name === 'User passes').dispose();
  }
});

test('eight full-size passes take two targets, and no pass reads the target it draws into', () => {
  const { renderer, state } = rendererWith(Array.from({ length: 8 }, (_, index) => passNamed(`pass${index}`)));
  renderer.resolveFrame({ time: 0 });
  assert.equal(state.framebuffers, 2);
  assert.equal(renderer.textureBytes, 4 + 2 * 16 * 9 * 4);
  assert.ok(state.draws.length >= 9, 'eight passes and the edge smoothing draw');
  for (const draw of state.draws) assert.notEqual(draw.writes, draw.reads ?? Symbol('none'));
  // Each pass after the first reads what the pass before it drew.
  const passDraws = state.draws.slice(0, 8);
  for (let index = 1; index < passDraws.length; index++) assert.equal(passDraws[index].reads, passDraws[index - 1].writes);
  renderer.resolveFrame({ time: 1 });
  assert.equal(state.framebuffers, 2, 'the next frame reuses the pool');
});

test('a smaller pass gets its own size, and the pool frees what a frame no longer uses', () => {
  const { renderer, state } = rendererWith([passNamed('small', { scale: 0.5 }), passNamed('full'), passNamed('again')]);
  renderer.resolveFrame({ time: 0 });
  assert.equal(state.framebuffers, 3);
  assert.equal(renderer.textureBytes, 4 + (8 * 5 + 2 * 16 * 9) * 4);
  renderer.userPasses.set([passNamed('only')]);
  renderer.resolveFrame({ time: 1 });
  assert.equal(renderer.textureBytes, 4 + 16 * 9 * 4, 'one pass before the edge smoothing keeps one target');
  renderer.userPasses.set([]);
  renderer.postStages.find(stage => stage.name === 'User passes').releaseTargets();
  assert.equal(renderer.textureBytes, 4);
});
