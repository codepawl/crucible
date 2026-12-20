import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { normalizeAgentLook } from '../src/agent-look.js';

test('a physical sky keeps the clear distance and unlit fog opt-in independent of aerial perspective', () => {
  const environment = { world: true, sky: { type: 'physical' }, fogStart: 80, fogUnlit: true };
  const look = normalizeAgentLook({ environment });
  assert.equal(look.environment.fogStart, 80);
  assert.equal(look.environment.fogUnlit, true);
  assert.deepEqual(look, normalizeAgentLook(look));
  assert.throws(() => normalizeAgentLook({ environment: { fogStart: -1 } }), /fogStart/);
  assert.throws(() => normalizeAgentLook({ environment: { fogUnlit: 1 } }), /fogUnlit/);
});

test('inspection checks depth along the view axis, including scaled parts, and ignores hidden parts', () => {
  const part = { geometry: 'box', material: 'white' };
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'white', color: [1, 1, 1] }],
    geometries: [{ id: 'box', type: 'box' }],
    nodes: [
      { ...part, id: 'deck', scale: [9000, 1, 100] },
      { ...part, id: 'hidden', visible: false, scale: [1, 1, 9000] },
    ],
    camera: { eye: [0, 0, 10], target: [0, 0, 0], far: 20 },
  });
  const warnings = () => (scene.inspect().diagnostics ?? []).filter(item => item.kind === 'camera-far-clipping');
  assert.equal(warnings().length, 1);
  assert.equal(warnings()[0].target, 'deck');
  assert.match(warnings()[0].fix, /set-camera/);
  scene.apply([{ type: 'set-camera', far: 200 }], { expectedRevision: 0 });
  assert.deepEqual(warnings(), []);
});
