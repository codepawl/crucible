import assert from 'node:assert/strict';
import test from 'node:test';
import { markLiveGeometry } from '../src/live-geometry.js';
import { updatePartVertices } from '../src/update-part-vertices.js';
import { updateWebGpuPartVertices, uploadLiveGeometry } from '../src/glaze-webgpu-live-geometry.js';

function createFakeWebGpuHarness({ withExtraStreams = false, reindexed = false } = {}) {
  const writes = [];
  let forgotCascadeFits = 0;
  const geometry = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  };
  if (withExtraStreams) {
    geometry.skyVisibility = new Float32Array([0.5, 0.75, 1]);
    geometry.tangents = new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]);
    geometry.colors = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    geometry.vertexOpacity = new Float32Array([0.2, 0.5, 0.9]);
  }
  if (reindexed) markLiveGeometry(geometry, { reindexed: true });
  const part = { name: 'cloth', geometry, material: { tag: 'standard' } };
  const batch = {
    geometry,
    parts: [part],
    positionBuffer: 'posBuf',
    normalBuffer: 'normBuf',
    indexBuffer: 'idxBuf',
    skyVisibilityBuffer: withExtraStreams ? 'skyBuf' : null,
    tangentBuffer: withExtraStreams ? 'tanBuf' : null,
    colorBuffer: withExtraStreams ? 'colBuf' : null,
    hasTangents: withExtraStreams,
    hasVertexColors: withExtraStreams,
    deformed: false,
    bounds: { center: [0.5, 0.5, 0], radius: 1 },
    sortCenter: [0.5, 0.5, 0],
    liveGeometry: false,
  };
  const renderer = {
    device: {
      queue: {
        writeBuffer(buffer, offset, data) {
          writes.push({ buffer, offset, values: Array.from(data) });
        },
      },
    },
    batches: [batch],
    shadowCascades: { forgetFits() { forgotCascadeFits += 1; } },
    shadowsDirty: false,
    cachedShadowKey: 'stale',
    updatePartVertices(target, positions, normals, options) {
      return updateWebGpuPartVertices(this, target, positions, normals, options);
    },
  };
  return { renderer, batch, part, geometry, writes, getForgotCascadeFits: () => forgotCascadeFits };
}

test('uploadLiveGeometry ignores static geometry and rewrites every live GPU stream in place', () => {
  const { renderer, batch, geometry, writes, getForgotCascadeFits } = createFakeWebGpuHarness({ withExtraStreams: true });
  assert.equal(uploadLiveGeometry(renderer, batch), false);
  assert.equal(writes.length, 0);

  markLiveGeometry(geometry, { reindexed: true });
  geometry.positions.set([0, 0, 4, 1, 0, 4, 0, 1, 4]);
  geometry.indices.set([2, 1, 0]);
  assert.equal(uploadLiveGeometry(renderer, batch), true);
  assert.deepEqual(writes.map(entry => entry.buffer), ['posBuf', 'normBuf', 'idxBuf', 'skyBuf', 'tanBuf', 'colBuf']);
  assert.deepEqual(writes[0].values, [0, 0, 4, 1, 0, 4, 0, 1, 4]);
  assert.deepEqual(writes[2].values, [2, 1, 0]);
  assert.deepEqual(writes[5].values, [1, 0, 0, 0.20000000298023224, 0, 1, 0, 0.5, 0, 0, 1, 0.8999999761581421]);
  assert.equal(batch.bounds.center[2], 4);
  assert.equal(batch.sortCenter[2], 4);
  assert.equal(getForgotCascadeFits(), 1);
});

test('updatePartVertices dispatches to WebGPU renderer and refreshes GPU buffers, bounds and shadows', () => {
  const { renderer, batch, part, geometry, writes, getForgotCascadeFits } = createFakeWebGpuHarness({ withExtraStreams: true });
  const positions = new Float32Array([0, 0, 8, 1, 0, 8, 0, 1, 8]);
  const normals = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]);
  const skyVisibility = new Float32Array([0.1, 0.2, 0.3]);
  const indices = new Uint32Array([2, 0, 1]);

  const returned = updatePartVertices(renderer, part, positions, normals, { skyVisibility, indices });
  assert.equal(returned, part);
  assert.deepEqual(writes.map(entry => entry.buffer), ['posBuf', 'normBuf', 'tanBuf', 'skyBuf', 'idxBuf']);
  assert.deepEqual(Array.from(geometry.positions), Array.from(positions));
  assert.deepEqual(Array.from(geometry.normals), Array.from(normals));
  assert.deepEqual(Array.from(geometry.indices), [2, 0, 1]);
  assert.equal(batch.bounds.center[2], 8);
  assert.equal(batch.sortCenter[2], 8);
  assert.equal(batch.liveGeometry, true);
  assert.equal(renderer.shadowsDirty, true);
  assert.equal(renderer.cachedShadowKey, null);
  assert.equal(getForgotCascadeFits(), 1);
});

test('updateWebGpuPartVertices validates rigid parts, finite floats and matching stream counts before writing', () => {
  const { renderer, batch, part, geometry, writes } = createFakeWebGpuHarness({ withExtraStreams: true });
  assert.throws(() => updatePartVertices(renderer, { name: 'missing' }, geometry.positions), /Unknown part/);
  assert.throws(() => updatePartVertices(renderer, part, new Float32Array(12)), /3 per vertex/);
  assert.throws(() => updatePartVertices(renderer, part, new Float32Array([0, 0, NaN, 1, 0, 0, 0, 1, 0])), /pass finite numbers/);
  assert.throws(() => updatePartVertices(renderer, part, geometry.positions, undefined, { skyVisibility: new Float32Array(2) }), /skyVisibility must be a Float32Array of 3/);
  assert.throws(() => updatePartVertices(renderer, part, geometry.positions, undefined, { indices: new Uint16Array(3) }), /indices must be a Uint32Array of 3/);
  batch.deformed = true;
  assert.throws(() => updatePartVertices(renderer, part, geometry.positions), /rigid parts/);
  assert.equal(writes.length, 0, 'failed checks write no GPU buffers');
});
