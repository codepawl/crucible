import assert from 'node:assert/strict';
import test from 'node:test';
import { box, cylinder, grid } from '../src/geometry.js';
import { capsule, plane, sizedBox, sizedCylinder } from '../src/geometry-v2.js';
import { meshFromGeometry } from '../src/mesh-convert.js';
import { lintMesh } from '../src/mesh-lint.js';
import {
  registerRelationSolver,
  registerV2ConstraintSolver,
  requireRelationSolver,
  requireV2ConstraintSolver,
} from '../src/object-data-hooks.js';

function assertClosedManifoldAndOutward(mesh, label, { checkSmoothSeams = false } = {}) {
  assert.ok(mesh.positions instanceof Float32Array, `${label}: positions Float32Array`);
  assert.ok(mesh.normals instanceof Float32Array, `${label}: normals Float32Array`);
  assert.ok(mesh.indices instanceof Uint32Array, `${label}: indices Uint32Array`);
  assert.equal(mesh.positions.length, mesh.normals.length, `${label}: positions/normals length`);
  assert.equal(mesh.indices.length % 3, 0, `${label}: triangle index count`);

  const vertexCount = mesh.positions.length / 3;
  for (let offset = 0; offset < mesh.positions.length; offset += 3) {
    assert.ok(Number.isFinite(mesh.positions[offset]), `${label}: finite x`);
    assert.ok(Number.isFinite(mesh.positions[offset + 1]), `${label}: finite y`);
    assert.ok(Number.isFinite(mesh.positions[offset + 2]), `${label}: finite z`);
    const length = Math.hypot(mesh.normals[offset], mesh.normals[offset + 1], mesh.normals[offset + 2]);
    assert.ok(Math.abs(length - 1) < 1e-5, `${label}: unit normal (got ${length})`);
  }

  const weldedIds = new Map();
  const welded = new Uint32Array(vertexCount);
  const seamNormals = new Map();
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const offset = vertex * 3;
    const key = mesh.positions.subarray(offset, offset + 3).join(',');
    if (!weldedIds.has(key)) {
      weldedIds.set(key, weldedIds.size);
    }
    welded[vertex] = weldedIds.get(key);
    if (checkSmoothSeams) {
      const normal = [mesh.normals[offset], mesh.normals[offset + 1], mesh.normals[offset + 2]];
      const previous = seamNormals.get(key);
      if (previous) {
        for (let axis = 0; axis < 3; axis++) {
          assert.ok(Math.abs(normal[axis] - previous[axis]) < 1e-5, `${label}: smooth seam normal`);
        }
      } else {
        seamNormals.set(key, normal);
      }
    }
  }

  const edges = new Map();
  let signedVolume = 0;
  for (let offset = 0; offset < mesh.indices.length; offset += 3) {
    const firstIndex = mesh.indices[offset];
    const secondIndex = mesh.indices[offset + 1];
    const thirdIndex = mesh.indices[offset + 2];
    assert.ok(firstIndex < vertexCount && secondIndex < vertexCount && thirdIndex < vertexCount, `${label}: index in range`);

    const weldedTriangle = [welded[firstIndex], welded[secondIndex], welded[thirdIndex]];
    assert.equal(new Set(weldedTriangle).size, 3, `${label}: non-collapsed welded triangle`);

    const first = mesh.positions.subarray(firstIndex * 3, firstIndex * 3 + 3);
    const second = mesh.positions.subarray(secondIndex * 3, secondIndex * 3 + 3);
    const third = mesh.positions.subarray(thirdIndex * 3, thirdIndex * 3 + 3);
    const edgeAX = second[0] - first[0];
    const edgeAY = second[1] - first[1];
    const edgeAZ = second[2] - first[2];
    const edgeBX = third[0] - first[0];
    const edgeBY = third[1] - first[1];
    const edgeBZ = third[2] - first[2];
    const crossX = edgeAY * edgeBZ - edgeAZ * edgeBY;
    const crossY = edgeAZ * edgeBX - edgeAX * edgeBZ;
    const crossZ = edgeAX * edgeBY - edgeAY * edgeBX;
    assert.ok(Math.hypot(crossX, crossY, crossZ) > 1e-10, `${label}: nondegenerate triangle`);

    const normalSumX = mesh.normals[firstIndex * 3] + mesh.normals[secondIndex * 3] + mesh.normals[thirdIndex * 3];
    const normalSumY = mesh.normals[firstIndex * 3 + 1] + mesh.normals[secondIndex * 3 + 1] + mesh.normals[thirdIndex * 3 + 1];
    const normalSumZ = mesh.normals[firstIndex * 3 + 2] + mesh.normals[secondIndex * 3 + 2] + mesh.normals[thirdIndex * 3 + 2];
    assert.ok(crossX * normalSumX + crossY * normalSumY + crossZ * normalSumZ > 0, `${label}: outward CCW winding`);

    signedVolume += first[0] * (second[1] * third[2] - second[2] * third[1])
      + first[1] * (second[2] * third[0] - second[0] * third[2])
      + first[2] * (second[0] * third[1] - second[1] * third[0]);

    for (let corner = 0; corner < 3; corner++) {
      const start = weldedTriangle[corner];
      const end = weldedTriangle[(corner + 1) % 3];
      const edgeKey = `${Math.min(start, end)}:${Math.max(start, end)}`;
      const entry = edges.get(edgeKey) ?? { count: 0, direction: 0 };
      entry.count++;
      entry.direction += start < end ? 1 : -1;
      edges.set(edgeKey, entry);
    }
  }

  assert.ok(signedVolume / 6 > 0, `${label}: positive signed volume`);
  for (const edge of edges.values()) {
    assert.equal(edge.count, 2, `${label}: manifold edge count 2`);
    assert.equal(edge.direction, 0, `${label}: oppositely oriented edge pair`);
  }

  const converted = meshFromGeometry(mesh, { quads: false, tags: 'none' });
  const lintReport = lintMesh(converted, { geometry: false, topology: false });
  assert.deepEqual(lintReport.problems, [], `${label}: lintMesh reports zero topology/boundary issues`);
}

function measureBounds(positions) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      minimum[axis] = Math.min(minimum[axis], positions[offset + axis]);
      maximum[axis] = Math.max(maximum[axis], positions[offset + axis]);
    }
  }
  return { minimum, maximum };
}

function assertByteIdentical(first, second, label) {
  assert.deepEqual(Array.from(first.positions), Array.from(second.positions), `${label}: deterministic positions`);
  assert.deepEqual(Array.from(first.normals), Array.from(second.normals), `${label}: deterministic normals`);
  assert.deepEqual(Array.from(first.indices), Array.from(second.indices), `${label}: deterministic indices`);
  if (first.uvs || second.uvs) {
    assert.deepEqual(Array.from(first.uvs), Array.from(second.uvs), `${label}: deterministic uvs`);
  }
}

test('capsule builds closed manifold watertight geometry with continuous UVs and omitted equator barrel at height === 2 * radius', () => {
  const defaultCapsule = capsule();
  assertClosedManifoldAndOutward(defaultCapsule, 'capsule(default)', { checkSmoothSeams: true });
  const defaultBounds = measureBounds(defaultCapsule.positions);
  assert.ok(Math.abs(defaultBounds.minimum[0] + 0.25) < 1e-6 && Math.abs(defaultBounds.maximum[0] - 0.25) < 1e-6);
  assert.ok(Math.abs(defaultBounds.minimum[1] + 0.5) < 1e-6 && Math.abs(defaultBounds.maximum[1] - 0.5) < 1e-6);
  assert.ok(Math.abs(defaultBounds.minimum[2] + 0.25) < 1e-6 && Math.abs(defaultBounds.maximum[2] - 0.25) < 1e-6);

  assert.equal(defaultCapsule.uvs.length, (defaultCapsule.positions.length / 3) * 2);
  for (const coordinate of defaultCapsule.uvs) {
    assert.ok(Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 1, 'capsule UVs stay in [0..1]');
  }

  const tallCapsule = capsule(0.3, 1.8, 24, 6);
  assertClosedManifoldAndOutward(tallCapsule, 'capsule(0.3, 1.8)', { checkSmoothSeams: true });
  const tallBounds = measureBounds(tallCapsule.positions);
  assert.ok(Math.abs(tallBounds.minimum[1] + 0.9) < 1e-6 && Math.abs(tallBounds.maximum[1] - 0.9) < 1e-6);
  assert.ok(Math.abs(tallBounds.maximum[0] - 0.3) < 1e-6);

  // When height === 2 * radius, the zero-height barrel is omitted so equator vertices appear once per segment (+ seam).
  const sphereCapsule = capsule(0.4, 0.8, 24, 6);
  assertClosedManifoldAndOutward(sphereCapsule, 'capsule(height === 2*radius)', { checkSmoothSeams: true });
  let equatorVertexCount = 0;
  for (let offset = 0; offset < sphereCapsule.positions.length; offset += 3) {
    if (sphereCapsule.positions[offset + 1] === 0) {
      equatorVertexCount++;
    }
  }
  assert.equal(equatorVertexCount, 24 + 1, 'equator ring appears exactly once with no duplicate barrel seam');

  // Tiny Float32-indistinguishable excess over 2 * radius also avoids degenerate barrel triangles.
  const nearSphereCapsule = capsule(0.5, 1 + 1e-10, 16, 4);
  assertClosedManifoldAndOutward(nearSphereCapsule, 'capsule(near 2*radius)', { checkSmoothSeams: true });

  assertByteIdentical(capsule(0.35, 1.4, 20, 5), capsule(0.35, 1.4, 20, 5), 'capsule');

  assert.throws(() => capsule(0, 1), /radius/);
  assert.throws(() => capsule(-0.2, 1), /radius/);
  assert.throws(() => capsule(1e-50, 1), /radius/);
  assert.throws(() => capsule(NaN, 1), /Float32/);
  assert.throws(() => capsule(0.3, 0.59), /height/);
  assert.throws(() => capsule(0.3, Infinity), /Float32/);
  assert.throws(() => capsule(0.25, 1, 2, 8), /segments/);
  assert.throws(() => capsule(0.25, 1, 2049, 8), /segments/);
  assert.throws(() => capsule(0.25, 1, 32, 1), /rings/);
  assert.throws(() => capsule(0.25, 1, 32, 513), /rings/);
  assert.throws(() => capsule(0.25, 1, 2048, 512), /million vertices/);
});

test('plane builds Y-up XZ sheet with outward +Y CCW winding and [0..1] UVs while grid stays untouched', () => {
  const unitPlane = plane();
  assert.equal(unitPlane.positions.length / 3, 4);
  assert.equal(unitPlane.indices.length / 3, 2);
  assert.equal(unitPlane.uvs.length, 8);

  const widePlane = plane(4, 2.5, 8);
  assert.equal(widePlane.positions.length / 3, 81);
  assert.equal(widePlane.indices.length / 3, 128);
  const bounds = measureBounds(widePlane.positions);
  assert.deepEqual(bounds.minimum, [-2, 0, -1.25]);
  assert.deepEqual(bounds.maximum, [2, 0, 1.25]);

  for (let offset = 0; offset < widePlane.normals.length; offset += 3) {
    assert.deepEqual(Array.from(widePlane.normals.subarray(offset, offset + 3)), [0, 1, 0]);
  }
  for (const coordinate of widePlane.uvs) {
    assert.ok(Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 1);
  }
  for (let offset = 0; offset < widePlane.indices.length; offset += 3) {
    const first = widePlane.positions.subarray(widePlane.indices[offset] * 3, widePlane.indices[offset] * 3 + 3);
    const second = widePlane.positions.subarray(widePlane.indices[offset + 1] * 3, widePlane.indices[offset + 1] * 3 + 3);
    const third = widePlane.positions.subarray(widePlane.indices[offset + 2] * 3, widePlane.indices[offset + 2] * 3 + 3);
    const edgeAX = second[0] - first[0];
    const edgeAZ = second[2] - first[2];
    const edgeBX = third[0] - first[0];
    const edgeBZ = third[2] - first[2];
    const crossY = edgeAZ * edgeBX - edgeAX * edgeBZ;
    assert.ok(crossY > 0, 'plane triangles wind CCW when viewed from +Y');
  }

  // Existing v1 grid() remains XY facing +Z.
  const v1Grid = grid(2);
  for (let offset = 0; offset < v1Grid.normals.length; offset += 3) {
    assert.deepEqual(Array.from(v1Grid.normals.subarray(offset, offset + 3)), [0, 0, 1]);
  }

  assertByteIdentical(plane(3, 5, 4), plane(3, 5, 4), 'plane');

  assert.throws(() => plane(0, 1), /width/);
  assert.throws(() => plane(1, -2), /depth/);
  assert.throws(() => plane(NaN, 1), /Float32/);
  assert.throws(() => plane(1, 1, 0), /segments/);
  assert.throws(() => plane(1, 1, 65), /segments/);
});

test('sizedBox builds meter-baked closed manifolds with isotropic bevels while unit box stays untouched', () => {
  const sharpBox = sizedBox(2, 3, 4);
  assert.equal(sharpBox.positions.length / 3, 24);
  assertClosedManifoldAndOutward(sharpBox, 'sizedBox(sharp)');
  const sharpBounds = measureBounds(sharpBox.positions);
  assert.deepEqual(sharpBounds.minimum, [-1, -1.5, -2]);
  assert.deepEqual(sharpBounds.maximum, [1, 1.5, 2]);

  const splitBox = sizedBox(2, 3, 4, 0, 4, true);
  assert.equal(splitBox.positions.length / 3, 6 * 25);
  assertClosedManifoldAndOutward(splitBox, 'sizedBox(splitFlatFaces)');

  // Non-uniform 4 x 1 x 2 box with 0.1 m isotropic bevel: fillet radius is 0.1 m along every axis.
  const beveledBox = sizedBox(4, 1, 2, 0.1, 6);
  assertClosedManifoldAndOutward(beveledBox, 'sizedBox(4, 1, 2, bevel=0.1)', { checkSmoothSeams: true });
  const beveledBounds = measureBounds(beveledBox.positions);
  assert.ok(Math.abs(beveledBounds.minimum[0] + 2) < 1e-6 && Math.abs(beveledBounds.maximum[0] - 2) < 1e-6);
  assert.ok(Math.abs(beveledBounds.minimum[1] + 0.5) < 1e-6 && Math.abs(beveledBounds.maximum[1] - 0.5) < 1e-6);
  assert.ok(Math.abs(beveledBounds.minimum[2] + 1) < 1e-6 && Math.abs(beveledBounds.maximum[2] - 1) < 1e-6);

  const coreHalf = [2 - 0.1, 0.5 - 0.1, 1 - 0.1];
  for (let offset = 0; offset < beveledBox.positions.length; offset += 3) {
    const px = beveledBox.positions[offset];
    const py = beveledBox.positions[offset + 1];
    const pz = beveledBox.positions[offset + 2];
    const cx = Math.max(-coreHalf[0], Math.min(coreHalf[0], px));
    const cy = Math.max(-coreHalf[1], Math.min(coreHalf[1], py));
    const cz = Math.max(-coreHalf[2], Math.min(coreHalf[2], pz));
    const distanceToCore = Math.hypot(px - cx, py - cy, pz - cz);
    assert.ok(Math.abs(distanceToCore - 0.1) < 1e-5, `isotropic bevel distance 0.1 m (got ${distanceToCore})`);
  }

  const fullFilletBox = sizedBox(2, 1, 2, 0.5, 4);
  assertClosedManifoldAndOutward(fullFilletBox, 'sizedBox(bevel === minHalf)', { checkSmoothSeams: true });

  // Unit v1 box() keeps its unit extent and 0.08 default bevel.
  const v1Box = box();
  const v1Bounds = measureBounds(v1Box.positions);
  assert.ok(Math.abs(v1Bounds.maximum[0] - 0.5) < 1e-6);
  assert.ok(v1Box.positions.length / 3 > 24);

  assertByteIdentical(sizedBox(3, 1.5, 2, 0.12, 5), sizedBox(3, 1.5, 2, 0.12, 5), 'sizedBox');

  assert.throws(() => sizedBox(0, 1, 1), /width/);
  assert.throws(() => sizedBox(1, -1, 1), /height/);
  assert.throws(() => sizedBox(1, 1, 0), /depth/);
  assert.throws(() => sizedBox(4, 1, 2, -0.05), /bevel/);
  assert.throws(() => sizedBox(4, 1, 2, 0.51), /bevel/);
  assert.throws(() => sizedBox(1000, 1, 1, 1e-14), /bevel/);
  assert.throws(() => sizedBox(1, 1, 1, 0.1, 0), /subdivisions/);
});

test('sizedCylinder builds meter-baked closed manifolds with isotropic bevels while v1 cylinder stays untouched', () => {
  const sharpCylinder = sizedCylinder(0.5, 2, 32, 0, 6);
  assertClosedManifoldAndOutward(sharpCylinder, 'sizedCylinder(sharp)');
  const sharpBounds = measureBounds(sharpCylinder.positions);
  assert.ok(Math.abs(sharpBounds.minimum[0] + 0.5) < 1e-6 && Math.abs(sharpBounds.maximum[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(sharpBounds.minimum[1] + 1) < 1e-6 && Math.abs(sharpBounds.maximum[1] - 1) < 1e-6);

  // Tall non-uniform cylinder with 0.08 m isotropic bevel: radial inset and vertical bevel height are both 0.08 m.
  const beveledCylinder = sizedCylinder(0.4, 3, 32, 0.08, 6);
  assertClosedManifoldAndOutward(beveledCylinder, 'sizedCylinder(0.4, 3, bevel=0.08)', { checkSmoothSeams: true });
  const beveledBounds = measureBounds(beveledCylinder.positions);
  assert.ok(Math.abs(beveledBounds.maximum[0] - 0.4) < 1e-6);
  assert.ok(Math.abs(beveledBounds.minimum[1] + 1.5) < 1e-6 && Math.abs(beveledBounds.maximum[1] - 1.5) < 1e-6);

  let maxFlatCapRadius = 0;
  let maxVerticalWallY = 0;
  for (let offset = 0; offset < beveledCylinder.positions.length; offset += 3) {
    const px = beveledCylinder.positions[offset];
    const py = beveledCylinder.positions[offset + 1];
    const pz = beveledCylinder.positions[offset + 2];
    const ny = beveledCylinder.normals[offset + 1];
    const radial = Math.hypot(px, pz);
    if (Math.abs(ny - 1) < 1e-5) {
      maxFlatCapRadius = Math.max(maxFlatCapRadius, radial);
    }
    if (Math.abs(ny) < 1e-5) {
      maxVerticalWallY = Math.max(maxVerticalWallY, Math.abs(py));
    }
  }
  assert.ok(Math.abs(maxFlatCapRadius - (0.4 - 0.08)) < 1e-5, `isotropic radial cap inset 0.08 m (got ${maxFlatCapRadius})`);
  assert.ok(Math.abs(maxVerticalWallY - (1.5 - 0.08)) < 1e-5, `isotropic vertical wall inset 0.08 m (got ${maxVerticalWallY})`);

  // Degenerate-cap and degenerate-wall boundary bevels still produce closed manifolds.
  assertClosedManifoldAndOutward(sizedCylinder(0.3, 1.2, 24, 0.3, 6), 'sizedCylinder(bevel === radius)', { checkSmoothSeams: true });
  assertClosedManifoldAndOutward(sizedCylinder(0.8, 0.4, 24, 0.2, 6), 'sizedCylinder(bevel === halfHeight)', { checkSmoothSeams: true });
  assertClosedManifoldAndOutward(sizedCylinder(0.5, 1, 24, 0.5, 6), 'sizedCylinder(bevel === radius === halfHeight)', { checkSmoothSeams: true });

  // Unit v1 cylinder() keeps radius 1, height 1, and default bevel 0.025.
  const v1Cylinder = cylinder();
  const v1Bounds = measureBounds(v1Cylinder.positions);
  assert.ok(Math.abs(v1Bounds.maximum[0] - 1) < 1e-6);
  assert.ok(Math.abs(v1Bounds.maximum[1] - 0.5) < 1e-6);

  assertByteIdentical(sizedCylinder(0.6, 2.2, 24, 0.05, 4), sizedCylinder(0.6, 2.2, 24, 0.05, 4), 'sizedCylinder');

  assert.throws(() => sizedCylinder(0, 1), /radius/);
  assert.throws(() => sizedCylinder(0.5, 0), /height/);
  assert.throws(() => sizedCylinder(0.5, 1, 2), /segments/);
  assert.throws(() => sizedCylinder(0.5, 1, 32, -0.01), /bevel/);
  assert.throws(() => sizedCylinder(0.5, 1, 32, 0.51), /bevel/);
  assert.throws(() => sizedCylinder(0.5, 0.4, 32, 0.25), /bevel/);
  assert.throws(() => sizedCylinder(0.5, 1, 32, 1e-50), /bevel/);
  assert.throws(() => sizedCylinder(0.5, 1, 32, 0.05, 0), /bevelSegments/);
});

test('object-data-hooks registers and requires v2 constraint solver independently of v1 relation solver', () => {
  registerV2ConstraintSolver(null);
  assert.throws(() => requireV2ConstraintSolver(), /sceneV2/);

  const previousRelationSolver = (() => {
    try {
      return requireRelationSolver();
    } catch {
      return null;
    }
  })();

  const mockV1Solver = () => 'v1';
  const mockV2Solver = () => 'v2';
  registerRelationSolver(mockV1Solver);
  registerV2ConstraintSolver(mockV2Solver);

  assert.equal(requireRelationSolver(), mockV1Solver);
  assert.equal(requireV2ConstraintSolver(), mockV2Solver);

  registerV2ConstraintSolver(null);
  registerRelationSolver(previousRelationSolver);
});
