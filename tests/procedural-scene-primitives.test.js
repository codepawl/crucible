import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { bakeMaterialPattern, normalizeMaterialPattern } from '../src/material-patterns.js';
import {
  applySineWaveDeform,
  applyVertexColors,
  FOLIAGE_CARD_SPECIES,
  generateFoliageCardGeometry,
  sampleFoliagePattern,
} from '../src/procedural-scene-primitives.js';

function baseRecipe(geometries, materials, nodes, motion) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries,
    materials,
    nodes,
    ...(motion ? { motion } : {}),
  };
}

test('per-vertex colors work on lathe, extrude, and mesh geometries and reject mismatched counts (#4145)', () => {
  // Lathe: profile of 3 points, 6 segments -> (6 + 1) * 3 = 21 vertices.
  const latheColors = Array.from({ length: 21 }, (_, index) => [index / 20, 0.3, 1 - index / 20]);
  const scene = createAgentScene(baseRecipe(
    [
      { id: 'koi', type: 'lathe', profile: [[0.05, 0], [0.3, 0.5], [0.04, 1]], segments: 6, colors: latheColors },
    ],
    [{ id: 'body', color: [1, 1, 1] }],
    [{ id: 'koi-node', geometry: 'koi', material: 'body' }],
  ));
  const geometry = scene.parts[0].geometry;
  assert.ok(geometry.colors instanceof Float32Array);
  assert.equal(geometry.colors.length, 21 * 3);
  assert.ok(Math.abs(geometry.colors[0] - 0) < 1e-6);
  assert.ok(Math.abs(geometry.colors[20 * 3] - 1) < 1e-6);

  // Flat RGB array on a mesh box (24 vertices -> 72 numbers) also works and matches byte-for-byte.
  const flatBoxColors = Array.from({ length: 24 * 3 }, (_, index) => (index % 3 === 0 ? 0.9 : 0.2));
  const meshScene = createAgentScene(baseRecipe(
    [{ id: 'painted-box', type: 'mesh', base: { type: 'box', bevel: 0 }, colors: flatBoxColors }],
    [{ id: 'mat', color: [1, 1, 1] }],
    [{ id: 'n', geometry: 'painted-box', material: 'mat' }],
  ));
  assert.equal(meshScene.parts[0].geometry.colors.length, 24 * 3);
  assert.ok(Math.abs(meshScene.parts[0].geometry.colors[0] - 0.9) < 1e-6);

  // Extrude with explicit vertex colors matches exact vertex count or throws an actionable error.
  const probeExtrude = createAgentScene(baseRecipe(
    [{ id: 'fin', type: 'extrude', contour: [[0, 0], [1, 0], [0.5, 1]], depth: 0.2 }],
    [{ id: 'mat', color: [1, 1, 1] }],
    [{ id: 'n', geometry: 'fin', material: 'mat' }],
  ));
  const extrudeVertexCount = probeExtrude.parts[0].geometry.positions.length / 3;
  const extrudeColors = Array.from({ length: extrudeVertexCount }, () => [0.2, 0.6, 0.4]);
  const coloredExtrude = createAgentScene(baseRecipe(
    [{ id: 'fin', type: 'extrude', contour: [[0, 0], [1, 0], [0.5, 1]], depth: 0.2, colors: extrudeColors }],
    [{ id: 'mat', color: [1, 1, 1] }],
    [{ id: 'n', geometry: 'fin', material: 'mat' }],
  ));
  assert.equal(coloredExtrude.parts[0].geometry.colors.length, extrudeVertexCount * 3);

  assert.throws(() => createAgentScene(baseRecipe(
    [{ id: 'bad', type: 'lathe', profile: [[0.1, 0], [0.2, 1]], segments: 6, colors: [[1, 0, 0]] }],
    [{ id: 'mat', color: [1, 1, 1] }],
    [{ id: 'n', geometry: 'bad', material: 'mat' }],
  )), /matching this geometry's vertex count/);
  assert.throws(() => applyVertexColors({ positions: new Float32Array(9) }, [[1.5, 0, 0], [0, 0, 0], [0, 0, 0]]), /0 to 1/);
});

test('procedural foliageCard geometry and foliage alpha-cutout pattern are deterministic and produce masked alpha (#4145)', () => {
  for (const species of FOLIAGE_CARD_SPECIES) {
    const first = generateFoliageCardGeometry({ species, cards: 6, width: 0.8, height: 1.0, seed: 42 });
    const second = generateFoliageCardGeometry({ species, cards: 6, width: 0.8, height: 1.0, seed: 42 });
    assert.deepEqual(first.positions, second.positions, `${species} positions are deterministic`);
    assert.deepEqual(first.normals, second.normals);
    assert.deepEqual(first.uvs, second.uvs);
    assert.deepEqual(first.indices, second.indices);
    assert.equal(first.positions.length / 3, 6 * 8);
    assert.equal(first.indices.length, 6 * 18);
  }

  const pattern = normalizeMaterialPattern({ type: 'foliage', mapping: 'uv', resolution: 256, count: 10, seed: 7 });
  const baked = bakeMaterialPattern(pattern);
  const rgba = baked.map.image.data;
  let opaqueCount = 0;
  let transparentCount = 0;
  for (let offset = 3; offset < rgba.length; offset += 4) {
    if (rgba[offset] === 255) opaqueCount += 1;
    else if (rgba[offset] === 0) transparentCount += 1;
  }
  const share = opaqueCount / (256 * 256);
  assert.ok(share > 0.10 && share < 0.75, `foliage alpha cutout share should be organic (got ${share.toFixed(3)})`);
  assert.ok(transparentCount > 1000, 'transparent background surrounds foliage spray');

  // Declarative recipe combining foliageCard geometry + foliage pattern material builds cleanly.
  const scene = createAgentScene(baseRecipe(
    [{ id: 'spray', type: 'foliageCard', species: 'pine', cards: 5, width: 0.7, height: 0.9, seed: 3 }],
    [{ id: 'needles', tag: 'foliage', alphaMode: 'mask', alphaCutoff: 0.45, doubleSided: true, pattern: { type: 'foliage', mapping: 'uv', count: 12, seed: 3 } }],
    [{ id: 'pine-spray', geometry: 'spray', material: 'needles' }],
  ));
  assert.equal(scene.parts.length, 1);
  assert.equal(scene.parts[0].geometry.positions.length / 3, 40);
  assert.ok(sampleFoliagePattern(0.5, 0.5, 1, 8).alpha === 1, 'center stem is covered');
  assert.equal(sampleFoliagePattern(0.02, 0.02, 1, 8).alpha, 0, 'corner background is transparent');
});

test('lightweight sine wave deformer displaces vertices along axis, honors pinStart, and animates via waveTime tracks (#4145)', () => {
  const scene = createAgentScene(baseRecipe(
    [{
      id: 'reed',
      type: 'grid',
      segments: 8,
      wave: { axis: 'x', displaceAxis: 'z', amplitude: 0.25, wavelength: 1.0, speed: 1.0, pinStart: true },
    }],
    [{ id: 'green', color: [0.2, 0.6, 0.25] }],
    [{ id: 'reed-node', geometry: 'reed', material: 'green' }],
    {
      duration: 2,
      loop: true,
      tracks: [{
        kind: 'geometry',
        id: 'reed',
        property: 'waveTime',
        keyframes: [{ time: 0, value: 0 }, { time: 2, value: 2 }],
      }],
    },
  ));

  const restPositions = new Float32Array(scene.parts[0].geometry.positions);
  // Check pinned start: vertices at minimum X keep Z = 0 while vertices at maximum X displace cleanly.
  let minX = Infinity;
  for (let offset = 0; offset < restPositions.length; offset += 3) {
    if (restPositions[offset] < minX) minX = restPositions[offset];
  }
  for (let offset = 0; offset < restPositions.length; offset += 3) {
    if (Math.abs(restPositions[offset] - minX) < 1e-5) {
      assert.ok(Math.abs(restPositions[offset + 2]) < 1e-6, 'pinned start vertex does not displace');
    }
  }

  // Seeking waveTime animates positions in place without changing topologyRevision.
  const initialTopology = scene.topologyRevision;
  scene.sampleMotion(0.35);
  const movedPositions = new Float32Array(scene.parts[0].geometry.positions);
  let maxDelta = 0;
  for (let offset = 2; offset < movedPositions.length; offset += 3) {
    maxDelta = Math.max(maxDelta, Math.abs(movedPositions[offset] - restPositions[offset]));
  }
  assert.ok(maxDelta > 0.1, `waveTime track should move vertices noticeably (maxDelta=${maxDelta})`);
  assert.equal(scene.topologyRevision, initialTopology, 'waveTime seek updates vertices in place');

  // Direct helper rejects invalid axis and out-of-range amplitude.
  assert.throws(() => applySineWaveDeform({ positions: new Float32Array(9) }, { axis: 'w' }), /x, y, z/);
  assert.throws(() => applySineWaveDeform({ positions: new Float32Array(9) }, { amplitude: 50 }), /-10 to 10/);
});
