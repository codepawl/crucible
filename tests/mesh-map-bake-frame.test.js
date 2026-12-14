import assert from 'node:assert/strict';
import test from 'node:test';
import { bakeHighToLowMaps, bakeHighToLowNormalMap } from '../src/mesh-map-bake.js';

// The renderer reads a normal map in the frame of the interpolated vertex normal, so the bake must write it in that frame (#3845).

// A UV sphere of the given radius with smooth vertex normals, u around the sphere and v from the top pole down.
function uvSphere(radius, segments, rings, { withUvs }) {
  const positions = [];
  const normals = [];
  const uvs = [];
  for (let ring = 0; ring <= rings; ring++) {
    for (let segment = 0; segment <= segments; segment++) {
      const polar = (ring / rings) * Math.PI;
      const around = (segment / segments) * 2 * Math.PI;
      const direction = [Math.sin(polar) * Math.cos(around), Math.cos(polar), Math.sin(polar) * Math.sin(around)];
      positions.push(...direction.map(value => value * radius));
      normals.push(...direction);
      uvs.push(segment / segments, ring / rings);
    }
  }
  const indices = [];
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const first = ring * (segments + 1) + segment;
      const below = first + segments + 1;
      indices.push(first, first + 1, below, first + 1, below + 1, below);
    }
  }
  const mesh = { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
  return withUvs ? { ...mesh, uvs: Float32Array.from(uvs) } : mesh;
}

test('a smooth high sphere baked onto a smooth-shaded low sphere of the same size stays flat blue', () => {
  const low = uvSphere(1, 16, 8, { withUvs: true });
  const high = uvSphere(1, 128, 64, { withUvs: false });
  const { normal, hitTexels } = bakeHighToLowMaps(low, high, { resolution: 128, cage: 0.3 });
  assert.ok(hitTexels > 128 * 128 * 0.6, `only ${hitTexels} texels met the sphere`);
  let worst = 0;
  for (let offset = 0; offset < normal.data.length; offset += 4) {
    worst = Math.max(worst, Math.abs(normal.data[offset] - 128), Math.abs(normal.data[offset + 1] - 128), 250 - normal.data[offset + 2]);
  }
  assert.ok(worst <= 14, `a texel is ${worst} levels from flat blue; the renderer already shades the smooth low sphere with this normal`);
});

const RIDGE_CREST_HEIGHT = 0.3;
const RIDGE_SLOPES = [RIDGE_CREST_HEIGHT, -RIDGE_CREST_HEIGHT];

function ridgeNormal(rise) {
  const length = Math.hypot(rise, 1);
  return [-rise / length, 0, 1 / length];
}

// Two faces that meet along u = 0.5, shaded with smooth vertex normals, and a smooth parabola through the same three edges.
function ridgeMeshes() {
  const crest = [0, 0, 0.3];
  const lowPositions = [-1, -1, 0, -1, 1, 0, 0, -1, crest[2], 0, 1, crest[2], 1, -1, 0, 1, 1, 0];
  const vertexNormals = [ridgeNormal(RIDGE_SLOPES[0]), [0, 0, 1], ridgeNormal(RIDGE_SLOPES[1])];
  const low = {
    positions: Float32Array.from(lowPositions),
    normals: Float32Array.from(vertexNormals.flatMap(normal => [...normal, ...normal])),
    uvs: Float32Array.from([0, 0, 0, 1, 0.5, 0, 0.5, 1, 1, 0, 1, 1]),
    indices: Uint32Array.from([0, 2, 3, 0, 3, 1, 2, 4, 5, 2, 5, 3]),
  };
  const columns = 128;
  const highPositions = [];
  for (let column = 0; column <= columns; column++) {
    const x = -1 + (2 * column) / columns;
    const height = RIDGE_CREST_HEIGHT * (1 - x * x);
    highPositions.push(x, -1.2, height, x, 1.2, height);
  }
  const highIndices = [];
  for (let column = 0; column < columns; column++) {
    const first = column * 2;
    highIndices.push(first, first + 2, first + 3, first, first + 3, first + 1);
  }
  return { low, high: { positions: Float32Array.from(highPositions), indices: Uint32Array.from(highIndices) }, vertexNormals };
}

// The world normal the renderer reads from a texel `along` (0 to 1) across the ridge: its frame is the interpolated vertex normal,
// the face's direction of u made perpendicular to it, and the bitangent toward increasing v (up the ridge here).
function decodedWorldNormal(map, column, along, vertexNormals) {
  const firstHalf = along < 0.5;
  const share = firstHalf ? along / 0.5 : (along - 0.5) / 0.5;
  const [from, to] = firstHalf ? [vertexNormals[0], vertexNormals[1]] : [vertexNormals[1], vertexNormals[2]];
  const blended = [0, 1, 2].map(axis => from[axis] * (1 - share) + to[axis] * share);
  const normal = blended.map(value => value / Math.hypot(...blended));
  const direction = [1, 0, firstHalf ? RIDGE_SLOPES[0] : RIDGE_SLOPES[1]];
  const alongNormal = direction[0] * normal[0] + direction[2] * normal[2];
  const flattened = direction.map((value, axis) => value - normal[axis] * alongNormal);
  const tangent = flattened.map(value => value / Math.hypot(...flattened));
  const bitangent = [normal[1] * tangent[2] - normal[2] * tangent[1], normal[2] * tangent[0] - normal[0] * tangent[2], normal[0] * tangent[1] - normal[1] * tangent[0]];
  const offset = ((map.width >> 1) * map.width + column) * 4;
  const local = [0, 1, 2].map(channel => (map.data[offset + channel] / 255) * 2 - 1);
  return [0, 1, 2].map(axis => tangent[axis] * local[0] + bitangent[axis] * local[1] + normal[axis] * local[2]);
}

function degreesBetween(first, second) {
  const cosine = first.reduce((sum, value, axis) => sum + value * second[axis], 0);
  return (Math.acos(Math.min(1, cosine)) * 180) / Math.PI;
}

test('texels on both sides of a shared edge decode to world normals that agree', () => {
  const { low, high, vertexNormals } = ridgeMeshes();
  const resolution = 64;
  const map = bakeHighToLowNormalMap(low, high, { resolution, cage: 0.3 });
  const beforeEdge = decodedWorldNormal(map, 31, (31 + 0.5) / resolution, vertexNormals);
  const afterEdge = decodedWorldNormal(map, 32, (32 + 0.5) / resolution, vertexNormals);
  const disagreement = degreesBetween(beforeEdge, afterEdge);
  assert.ok(disagreement < 3, `the two sides of the edge disagree by ${disagreement.toFixed(1)} degrees`);
  const offCrest = degreesBetween(beforeEdge, [0, 0, 1]);
  assert.ok(offCrest < 3, `the crest should face +z but the baked normal is ${offCrest.toFixed(1)} degrees off`);
});
