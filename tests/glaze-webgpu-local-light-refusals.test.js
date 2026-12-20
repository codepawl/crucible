import assert from 'node:assert/strict';
import { test } from 'node:test';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

const part = { name: 'card', geometry: { positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }, matrix: new Float32Array(16), material: { color: [0.8, 0.4, 0.2], roughness: 0.4 } };
const point = { position: [0, 2, 0], color: [1, 1, 1], intensity: 3 };
const spot = { position: [0, 2, 0], direction: [0, -1, 0], angle: 0.5, intensity: 5 };

function verdict(list, light) {
  return supportsWebGpuGlazeScene([part], { environment: { [list]: [light] } });
}

test('plain point and spot lights stay on WebGPU (#4362)', () => {
  assert.deepEqual(verdict('pointLights', point).reasons, []);
  assert.deepEqual(verdict('spotLights', spot).reasons, []);
  assert.deepEqual(verdict('pointLights', { ...point, castShadow: false }).reasons, []);
});

for (const [list, light, label] of [['pointLights', point, 'point'], ['spotLights', spot, 'spot']]) {
  test(`a ${label} light with castShadow goes to WebGL2 (#4362)`, () => {
    const result = verdict(list, { ...light, castShadow: true });
    assert.equal(result.supported, false);
    assert.match(result.reasons[0], new RegExp(`${label} lights with castShadow or an (?:invalid )?ies profile.*\\(#4362\\)`));
  });

  test(`a ${label} light with an invalid ies profile goes to WebGL2 (#4362)`, () => {
    const result = verdict(list, { ...light, ies: 'profile.ies' });
    assert.equal(result.supported, false);
    assert.match(result.reasons[0], new RegExp(`${label} lights with castShadow or an (?:invalid )?ies profile.*\\(#4362\\)`));
  });
}

test('only lights with an emission axis can carry a valid profile (#4362)', () => {
  const ies = { angles: [0, 12, 32, 75], candela: [0, 5, 1, 0] };
  assert.equal(verdict('pointLights', { ...point, ies }).supported, false);
  assert.equal(verdict('spotLights', { ...spot, ies }).supported, true);
  assert.equal(verdict('spotLights', { ...spot, ies, castShadow: true }).supported, false);
  assert.equal(verdict('spotLights', { ...spot, ies: { ...ies, angles: [0, 10, 5, 90] } }).supported, false);
});
