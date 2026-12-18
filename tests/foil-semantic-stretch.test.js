import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { box } from '../src/geometry.js';
import { applyMeshEdits, meshFromGeometry, loadMeshBooleans } from '../src/mesh.js';
import { generateGeometry } from '../src/agent-scene-geometry.js';
import { triangulateMesh } from '../src/mesh-render.js';
import { faceNormals } from '../src/mesh-normals.js';
import { registerSemanticUvWasm } from '../src/foil-wasm.js';

const WASM_PATH = resolve(import.meta.dirname, '../assets/wasm/foil_wasm.wasm');

function cornerPosition(mesh, corner) {
  const vertex = mesh.cornerVertices[corner];
  return [mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]];
}

// Ratio of the largest to the smallest singular value of the 3D to UV map of one triangle: 1 means square texels.
function triangleAnisotropy(mesh, corners) {
  const uv = mesh.attributes.corner.uv.data;
  const [first, second, third] = corners.map(corner => cornerPosition(mesh, corner));
  const edgeOne = second.map((value, axis) => value - first[axis]);
  const edgeTwo = third.map((value, axis) => value - first[axis]);
  const edgeOneLength = Math.hypot(...edgeOne);
  const along = edgeTwo.reduce((sum, value, axis) => sum + value * edgeOne[axis] / edgeOneLength, 0);
  const across = Math.hypot(...edgeTwo.map((value, axis) => value - along * edgeOne[axis] / edgeOneLength));
  if (edgeOneLength * across < 1e-10) return 1;
  const [uvFirst, uvSecond, uvThird] = corners.map(corner => [uv[corner * 2], uv[corner * 2 + 1]]);
  const uAlong = (uvSecond[0] - uvFirst[0]) / edgeOneLength;
  const vAlong = (uvSecond[1] - uvFirst[1]) / edgeOneLength;
  const uAcross = (uvThird[0] - uvFirst[0] - uAlong * along) / across;
  const vAcross = (uvThird[1] - uvFirst[1] - vAlong * along) / across;
  const halfTrace = (uAlong ** 2 + uAcross ** 2 + vAlong ** 2 + vAcross ** 2) / 2;
  const determinant = uAlong * vAcross - uAcross * vAlong;
  const spread = Math.sqrt(Math.max(0, halfTrace * halfTrace - determinant * determinant));
  return Math.sqrt(halfTrace + spread) / Math.sqrt(Math.max(1e-20, halfTrace - spread));
}

test('semantic unwrap keeps flat faces of a boolean part free of shear (#4406)', async () => {
  registerSemanticUvWasm(await readFile(WASM_PATH));
  await loadMeshBooleans();
  const plate = meshFromGeometry(box(0, 1));
  const size = [1.0, 0.36, 0.62];
  for (let index = 0; index < plate.positions.length; index++) plate.positions[index] *= size[index % 3];
  const cylinder = { type: 'cylinder', segments: 40, bevel: 0 };
  const resolveCutter = cutter => meshFromGeometry(generateGeometry(cutter, 250000));
  const { mesh } = applyMeshEdits(plate, [
    { op: 'boolean', operation: 'difference', cutter: cylinder, translation: [-0.32, 0, 0], scale: [0.09, 1, 0.09] },
    { op: 'boolean', operation: 'difference', cutter: cylinder, translation: [0.32, 0, 0], scale: [0.09, 1, 0.09] },
    { op: 'boolean', operation: 'difference', cutter: { type: 'box', bevel: 0 }, translation: [0, 0.18, 0], scale: [0.34, 0.16, 0.7] },
    { op: 'uv_unwrap', method: 'semantic', margin: 0.01 },
  ], { resolveCutter });
  const { normals } = faceNormals(mesh);
  const { triangleCorners, triangleFaces } = triangulateMesh(mesh, normals);
  let worstFlat = 1;
  for (let triangle = 0; triangle < triangleFaces.length; triangle++) {
    const face = triangleFaces[triangle];
    const normal = [normals[face * 3], normals[face * 3 + 1], normals[face * 3 + 2]];
    const axisAligned = Math.max(...normal.map(Math.abs)) > 0.9999;
    if (!axisAligned) continue;
    const corners = [0, 1, 2].map(offset => triangleCorners[triangle * 3 + offset]);
    worstFlat = Math.max(worstFlat, triangleAnisotropy(mesh, corners));
  }
  assert.ok(worstFlat < 1.01, `worst anisotropy on flat faces was ${worstFlat.toFixed(3)}`);
});
