import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CrucibleRenderer } from '../src/renderer.js';
import { ProgramNotReady } from '../src/gl-program.js';

const COMPLETION_STATUS_KHR = 0x91b1;

// A context whose driver reports the program built after `readsUntilBuilt` status reads.
function fakeContext(readsUntilBuilt) {
  let reads = 0;
  return {
    reads: () => reads,
    getExtension: name => (name === 'KHR_parallel_shader_compile' ? { COMPLETION_STATUS_KHR } : null),
    getProgramParameter: (program, parameter) => {
      if (parameter !== COMPLETION_STATUS_KHR) return true;
      reads += 1;
      return reads >= readsUntilBuilt;
    },
  };
}

function fakeRenderer(context, requireFeatureNames) {
  return { disposed: false, context, programsReady: async () => {}, requireFeatureNames };
}

const waterPart = { material: { tag: 'water' }, geometry: {} };
const prepareParts = (renderer, parts, options) => CrucibleRenderer.prototype.prepareParts.call(renderer, parts, options);

test('prepareParts waits for a main program that is still linking and asks again once it is built', async () => {
  const context = fakeContext(3);
  const requested = [];
  const renderer = fakeRenderer(context, features => {
    requested.push(features);
    if (context.reads() < 3) throw new ProgramNotReady({});
  });
  assert.equal(await prepareParts(renderer, [waterPart, { ...waterPart }]), true);
  assert.ok(requested.length >= 2, 'the first attempt meets the unfinished program and a later one finds it built');
  assert.ok(requested[0].includes('instanced'), 'more than one part asks for the instanced program');
});

test('prepareParts resolves false without asking on a renderer disposed while its programs build', async () => {
  let attempts = 0;
  const renderer = fakeRenderer(fakeContext(1), () => { attempts += 1; });
  renderer.programsReady = async () => { renderer.disposed = true; };
  assert.equal(await prepareParts(renderer, [waterPart]), false);
  assert.equal(attempts, 0);
});

test('prepareParts links at once past its deadline and says it had to', async () => {
  let attempts = 0;
  const renderer = fakeRenderer(fakeContext(Infinity), () => {
    attempts += 1;
    if (attempts === 1) throw new ProgramNotReady({});
  });
  assert.equal(await prepareParts(renderer, [waterPart], { timeoutMilliseconds: 20 }), false);
  assert.equal(attempts, 2);
});

test('prepareParts names what to pass when it gets no array', async () => {
  await assert.rejects(prepareParts(fakeRenderer(fakeContext(1), () => {}), null), /array of parts you will pass to replaceParts, got null/);
});
