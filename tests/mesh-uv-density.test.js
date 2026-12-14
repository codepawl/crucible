import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { DEFAULT_TEXTURE_SIZE, texelDensityOfFaces } from '../src/mesh-uv-density.js';

function twoQuadMesh({ firstUvScale = 1, secondUvScale = 0.5, secondSide = 1 } = {}) {
  const positions = Float32Array.from([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    2, 0, 0, 2 + secondSide, 0, 0, 2 + secondSide, secondSide, 0, 2, secondSide, 0,
  ]);
  const square = scale => [0, 0, scale, 0, scale, scale, 0, scale];
  const uv = Float32Array.from([...square(firstUvScale), ...square(secondUvScale).map(value => value + 0.5)]);
  return createMeshData({
    positions,
    faceOffsets: Uint32Array.from([0, 4, 8]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
    attributes: { point: {}, edge: {}, face: {}, corner: { uv: { size: 2, data: uv } } },
  });
}

test('a one metre quad mapped to the full UV square is 1024 texels per metre at 1024 px', () => {
  const mesh = twoQuadMesh({ firstUvScale: 1 });
  assert.equal(texelDensityOfFaces(mesh, [0], 1024), 1024);
  assert.equal(DEFAULT_TEXTURE_SIZE, 1024);
  assert.equal(texelDensityOfFaces(mesh, [0]), 1024, 'defaults to 1024 px');
});

test('a quad mapped to a quarter of the UV square is 512 texels per metre', () => {
  const mesh = twoQuadMesh({ firstUvScale: 0.5 });
  assert.equal(texelDensityOfFaces(mesh, [0], 1024), 512);
  assert.equal(texelDensityOfFaces(mesh, [0], 2048), 1024, 'density follows the texture size');
});

test('density rejects a bad texture size and a mesh without UVs', () => {
  const mesh = twoQuadMesh();
  assert.throws(() => texelDensityOfFaces(mesh, [0], 0), /textureSize must be a positive number/);
  const bare = createMeshData({
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0]),
    faceOffsets: Uint32Array.from([0, 3]),
    cornerVertices: Uint32Array.from([0, 1, 2]),
  });
  assert.throws(() => texelDensityOfFaces(bare, [0]), /needs a mesh with corner UVs/);
});
