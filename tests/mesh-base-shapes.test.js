import assert from 'node:assert/strict';
import test from 'node:test';
import { createBaseShape, BASE_SHAPES, BASE_SHAPE_NAMES, DEFAULT_BASE_SHAPE_VERTEX_CAP } from '../src/mesh-base-shapes.js';
import { loadBaseShapes, lintMesh, meshTags } from '../src/mesh.js';
import { vertexGroupNames } from '../src/mesh-data.js';

// Stated quality bounds. Measured values are in the pull request.
const EDGE_LENGTH_RATIO_LIMIT = 2.5;
const QUAD_SHARE_LIMIT = 0.99;
const SMALLEST_FACE_AREA_SHARE = 0.005;
const HEIGHT_TOLERANCE = 1e-6;
const SYMMETRY_TOLERANCE = 1e-9;

const built = new Map();
function shapeAt(name, detail, extra = {}) {
  const key = `${name}|${detail}|${JSON.stringify(extra)}`;
  if (!built.has(key)) built.set(key, createBaseShape(name, { detail, ...extra }));
  return built.get(key);
}

function cornersOf(mesh, face) {
  return Array.from(mesh.cornerVertices.subarray(mesh.faceOffsets[face], mesh.faceOffsets[face + 1]));
}

function triangleNormal(positions, first, second, third) {
  const origin = first * 3;
  const toSecond = second * 3;
  const toThird = third * 3;
  const ux = positions[toSecond] - positions[origin];
  const uy = positions[toSecond + 1] - positions[origin + 1];
  const uz = positions[toSecond + 2] - positions[origin + 2];
  const vx = positions[toThird] - positions[origin];
  const vy = positions[toThird + 1] - positions[origin + 1];
  const vz = positions[toThird + 2] - positions[origin + 2];
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

function inspect(mesh) {
  const positions = mesh.positions;
  const edgeUses = new Map();
  const edgeLengths = [];
  const faceAreas = [];
  let volume = 0;
  let foldedQuads = 0;
  let quads = 0;
  const parent = Int32Array.from({ length: mesh.vertexCount }, (value, index) => index);
  const find = vertex => {
    while (parent[vertex] !== vertex) {
      parent[vertex] = parent[parent[vertex]];
      vertex = parent[vertex];
    }
    return vertex;
  };
  for (let face = 0; face < mesh.faceCount; face++) {
    const corners = cornersOf(mesh, face);
    if (corners.length === 4) quads++;
    let area = 0;
    const normals = [];
    for (let corner = 1; corner + 1 < corners.length; corner++) {
      const normal = triangleNormal(positions, corners[0], corners[corner], corners[corner + 1]);
      normals.push(normal);
      area += Math.hypot(...normal) / 2;
      volume += (positions[corners[0] * 3] * normal[0] + positions[corners[0] * 3 + 1] * normal[1] + positions[corners[0] * 3 + 2] * normal[2]) / 6;
    }
    if (normals.length === 2 && normals[0][0] * normals[1][0] + normals[0][1] * normals[1][1] + normals[0][2] * normals[1][2] <= 0) foldedQuads++;
    faceAreas.push(area);
    corners.forEach((vertex, index) => {
      const next = corners[(index + 1) % corners.length];
      const key = Math.min(vertex, next) * 4_194_304 + Math.max(vertex, next);
      if (!edgeUses.has(key)) {
        edgeUses.set(key, 0);
        edgeLengths.push(Math.hypot(positions[vertex * 3] - positions[next * 3], positions[vertex * 3 + 1] - positions[next * 3 + 1], positions[vertex * 3 + 2] - positions[next * 3 + 2]));
      }
      edgeUses.set(key, edgeUses.get(key) + 1);
      parent[find(vertex)] = find(next);
    });
  }
  edgeLengths.sort((first, second) => first - second);
  faceAreas.sort((first, second) => first - second);
  const roots = new Set();
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) roots.add(find(vertex));
  return {
    edgesNotShared: [...edgeUses.values()].filter(count => count !== 2).length,
    euler: mesh.vertexCount - edgeUses.size + mesh.faceCount,
    components: roots.size,
    volume,
    foldedQuads,
    quadShare: quads / mesh.faceCount,
    edgeRatio: edgeLengths[edgeLengths.length - 1] / edgeLengths[edgeLengths.length >> 1],
    smallestAreaShare: faceAreas[0] / faceAreas[faceAreas.length >> 1],
    repeatedCorners: Array.from({ length: mesh.faceCount }, (value, face) => new Set(cornersOf(mesh, face)).size !== mesh.faceOffsets[face + 1] - mesh.faceOffsets[face]).filter(Boolean).length,
  };
}

function heightOf(mesh) {
  let low = Infinity;
  let high = -Infinity;
  for (let offset = 1; offset < mesh.positions.length; offset += 3) {
    low = Math.min(low, mesh.positions[offset]);
    high = Math.max(high, mesh.positions[offset]);
  }
  return { low, high };
}

function assertMirrorImages(mesh, other = mesh) {
  const keys = new Set();
  const positions = other.positions;
  for (let offset = 0; offset < positions.length; offset += 3) keys.add(`${positions[offset] + 0}|${positions[offset + 1]}|${positions[offset + 2]}`);
  let unmatched = 0;
  for (let offset = 0; offset < mesh.positions.length; offset += 3) {
    if (!keys.has(`${-mesh.positions[offset] + 0}|${mesh.positions[offset + 1]}|${mesh.positions[offset + 2]}`)) unmatched++;
  }
  assert.equal(unmatched, 0, `${unmatched} vertices have no mirror image within ${SYMMETRY_TOLERANCE}`);
}

function assertSolid(mesh, label) {
  const report = inspect(mesh);
  assert.equal(report.edgesNotShared, 0, `${label}: every edge must join exactly two faces`);
  assert.equal(report.euler, 2, `${label}: Euler characteristic of one closed sphere-like surface`);
  assert.equal(report.components, 1, `${label}: one connected piece`);
  assert.ok(report.volume > 0, `${label}: signed volume ${report.volume} must be positive (outward winding)`);
  assert.equal(report.foldedQuads, 0, `${label}: no folded quads`);
  assert.equal(report.repeatedCorners, 0, `${label}: no face repeats a vertex`);
  assert.ok(report.smallestAreaShare > SMALLEST_FACE_AREA_SHARE, `${label}: smallest face is ${report.smallestAreaShare} of the median`);
  return report;
}

for (const name of BASE_SHAPE_NAMES) {
  for (const detail of [0, 1, 2, 3]) {
    test(`${name} at detail ${detail} is one closed, manifold, outward quad mesh of the stated size`, () => {
      const mesh = shapeAt(name, detail);
      const report = assertSolid(mesh, `${name} detail ${detail}`);
      assert.ok(report.quadShare >= QUAD_SHARE_LIMIT, `quad share ${report.quadShare}`);
      assert.ok(report.edgeRatio < EDGE_LENGTH_RATIO_LIMIT, `longest edge over median edge is ${report.edgeRatio}`);
      const { low, high } = heightOf(mesh);
      assert.ok(Math.abs(high - low - 1) < HEIGHT_TOLERANCE, `height ${high - low}`);
      assert.equal(low, 0, 'stands on y = 0');
      assert.ok(mesh.vertexCount <= DEFAULT_BASE_SHAPE_VERTEX_CAP);
      if (name !== 'hand') assertMirrorImages(mesh);
    });
  }

  test(`${name} region groups and tags cover every vertex and face`, () => {
    const mesh = shapeAt(name, 2);
    const groups = vertexGroupNames(mesh);
    assert.ok(groups.length >= 3, 'at least three regions');
    for (const group of groups) assert.ok(BASE_SHAPES[name].regions.includes(group), `${group} is a listed region`);
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      let total = 0;
      for (const group of groups) total += mesh.attributes.point[`group:${group}`].data[vertex];
      assert.ok(Math.abs(total - 1) < 1e-5, `vertex ${vertex} has group weight ${total}`);
    }
    const tags = meshTags(mesh);
    assert.deepEqual([...tags].sort(), [...groups].sort());
    for (let face = 0; face < mesh.faceCount; face++) {
      assert.ok(tags.some(tag => mesh.attributes.face[`tag:${tag}`].data[face] === 1), `face ${face} has no tag`);
    }
  });

  test(`${name} gives the same bytes for the same options`, () => {
    const options = { detail: 1, size: 1.7 };
    const first = createBaseShape(name, options);
    const second = createBaseShape(name, options);
    assert.deepEqual(Buffer.from(first.positions.buffer), Buffer.from(second.positions.buffer));
    assert.deepEqual(Buffer.from(first.cornerVertices.buffer), Buffer.from(second.cornerVertices.buffer));
  });

  test(`${name} keeps its height for the smallest and the largest size`, () => {
    for (const size of [0.01, 4]) {
      const { low, high } = heightOf(createBaseShape(name, { detail: 0, size }));
      assert.ok(Math.abs(high - low - size) < HEIGHT_TOLERANCE, `size ${size} gave height ${high - low}`);
    }
  });

  test(`${name} stays solid, symmetric and free of sliver faces at the ends of every proportion range`, () => {
    const parameters = BASE_SHAPES[name].parameters;
    const variants = [];
    for (const [parameter, { min, max }] of Object.entries(parameters)) variants.push({ [parameter]: min }, { [parameter]: max });
    variants.push(Object.fromEntries(Object.entries(parameters).map(([parameter, { min }]) => [parameter, min])));
    variants.push(Object.fromEntries(Object.entries(parameters).map(([parameter, { max }]) => [parameter, max])));
    const details = name === 'biped' ? [0, 1, 2] : [0, 1];
    for (const variant of variants) {
      for (const detail of details) {
        if (detail === 2 && !('limbThickness' in variant)) continue;
        const mesh = createBaseShape(name, { detail, ...variant });
        assertSolid(mesh, `${name} detail ${detail} ${JSON.stringify(variant)}`);
        if (name !== 'hand' && detail === 0) assertMirrorImages(mesh);
      }
    }
  });
}

test('the proportion parameters change the shape', () => {
  const widthOf = mesh => {
    let widest = 0;
    for (let offset = 0; offset < mesh.positions.length; offset += 3) widest = Math.max(widest, Math.abs(mesh.positions[offset]));
    return widest;
  };
  assert.ok(widthOf(createBaseShape('biped', { detail: 0, limbThickness: 1.4 })) !== widthOf(createBaseShape('biped', { detail: 0, limbThickness: 0.8 })));
  assert.ok(widthOf(createBaseShape('bust', { detail: 0, shoulderWidth: 1.3 })) > widthOf(createBaseShape('bust', { detail: 0, shoulderWidth: 0.8 })));
  const fingerTop = createBaseShape('hand', { detail: 0, fingerLength: 1.2 });
  const shortFingers = createBaseShape('hand', { detail: 0, fingerLength: 0.8 });
  const palmShare = mesh => mesh.attributes.face['tag:palm'].data.reduce((total, flag) => total + flag, 0) / mesh.faceCount;
  assert.ok(palmShare(fingerTop) < palmShare(shortFingers), 'longer fingers leave the palm a smaller share of the surface');
});

function tagExtent(mesh, tag, axis) {
  const flags = mesh.attributes.face[`tag:${tag}`].data;
  let low = Infinity;
  let high = -Infinity;
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!flags[face]) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const value = mesh.positions[mesh.cornerVertices[corner] * 3 + axis];
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
  }
  return { low, high, length: high - low };
}

function widthAt(mesh, tag, low, high) {
  const flags = mesh.attributes.face[`tag:${tag}`].data;
  let left = Infinity;
  let right = -Infinity;
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!flags[face]) continue;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const vertex = mesh.cornerVertices[corner] * 3;
      const height = mesh.positions[vertex + 1];
      if (height < low || height > high) continue;
      left = Math.min(left, mesh.positions[vertex]);
      right = Math.max(right, mesh.positions[vertex]);
    }
  }
  return { width: right - left, gap: left };
}

test('the head sockets are mirror symmetric: every vertex has a mirror vertex within 1e-6', () => {
  for (const name of ['head', 'bust']) {
    const mesh = shapeAt(name, 1);
    const positions = mesh.positions;
    const cells = new Map();
    const cellOf = (x, y, z) => `${Math.round(x * 1e4)}|${Math.round(y * 1e4)}|${Math.round(z * 1e4)}`;
    for (let offset = 0; offset < positions.length; offset += 3) {
      const key = cellOf(positions[offset], positions[offset + 1], positions[offset + 2]);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(offset);
    }
    let unmatched = 0;
    for (let offset = 0; offset < positions.length; offset += 3) {
      const x = -positions[offset];
      const y = positions[offset + 1];
      const z = positions[offset + 2];
      let found = false;
      for (const dx of [-1, 0, 1]) {
        for (const dy of [-1, 0, 1]) {
          for (const dz of [-1, 0, 1]) {
            const candidates = cells.get(cellOf(x + dx * 1e-4, y + dy * 1e-4, z + dz * 1e-4)) ?? [];
            if (candidates.some(other => Math.hypot(positions[other] - x, positions[other + 1] - y, positions[other + 2] - z) < 1e-6)) found = true;
          }
        }
      }
      if (!found) unmatched++;
    }
    assert.equal(unmatched, 0, `${name}: ${unmatched} vertices have no mirror vertex within 1e-6`);
  }
});

test('the bust has a neck column about half the head width, with shoulders as wide as the chest and no step', () => {
  const mesh = shapeAt('bust', 1);
  const head = tagExtent(mesh, 'cranium', 1);
  const headWidth = widthAt(mesh, 'cranium', head.low, head.high).width;
  const jawLow = tagExtent(mesh, 'jaw', 1).low;
  const neckWidth = widthAt(mesh, 'neck', jawLow - 0.06, jawLow - 0.02).width;
  assert.ok(neckWidth > 0.4 * headWidth && neckWidth < 0.65 * headWidth, `neck ${neckWidth} against head ${headWidth}`);
  const chest = widthAt(mesh, 'chest', 0.05, 0.2).width;
  const shoulders = widthAt(mesh, 'shoulder.L', 0.1, 0.4).width * 2;
  assert.ok(chest > 0.85 * shoulders, `chest ${chest} against shoulders ${shoulders}`);
});

test('the biped is 7 to 7.5 heads tall with a neck, a waist, a gap between the legs and feet about one head long', () => {
  const mesh = shapeAt('biped', 1);
  const head = tagExtent(mesh, 'head', 1);
  const headsTall = 1 / head.length;
  assert.ok(headsTall >= 7 && headsTall <= 7.5, `${headsTall} heads tall`);
  const neck = tagExtent(mesh, 'neck', 1);
  assert.ok(neck.length > 0.05, 'a neck column shows below the chin');
  const chest = widthAt(mesh, 'torso', 0.72, 0.78).width;
  const waist = widthAt(mesh, 'torso', 0.6, 0.62).width;
  const pelvis = widthAt(mesh, 'torso', 0.5, 0.52).width;
  assert.ok(chest > pelvis, `shoulders ${chest} wider than pelvis ${pelvis}`);
  assert.ok(waist < 0.85 * Math.min(chest, pelvis), `waist ${waist} narrower than chest ${chest} and pelvis ${pelvis}`);
  for (const height of [0.3, 0.4, 0.45]) assert.ok(2 * widthAt(mesh, 'leg.L', height, height + 0.01).gap > 0.03, `legs are apart at ${height}`);
  const footLength = tagExtent(mesh, 'leg.L', 2).length;
  assert.ok(footLength > 0.8 * head.length && footLength < 1.3 * head.length, `foot ${footLength} against head ${head.length}`);
});

test('a right hand is the exact mirror image of the left hand with the same faces', () => {
  const left = shapeAt('hand', 1);
  const right = createBaseShape('hand', { detail: 1, side: 'right' });
  assertMirrorImages(right, left);
  assert.ok(inspect(right).volume > 0, 'winding stays outward after mirroring');
  assert.equal(right.faceCount, left.faceCount);
  assert.notDeepEqual(Buffer.from(right.positions.buffer), Buffer.from(left.positions.buffer));
});

test('the mesh entry loads the base shapes on demand and the result passes the mesh lint', async () => {
  const loaded = await loadBaseShapes();
  assert.equal(loaded.createBaseShape, createBaseShape);
  assert.equal(loaded.BASE_SHAPES, BASE_SHAPES);
  assert.deepEqual(loaded.BASE_SHAPE_NAMES, BASE_SHAPE_NAMES);
  assert.equal(await loadBaseShapes(), loaded, 'repeated calls share one module');
  for (const name of BASE_SHAPE_NAMES) assert.equal(lintMesh(shapeAt(name, 0)).ok, true, name);
});

test('a detail level that would pass the vertex cap is refused with the counts', () => {
  assert.throws(() => createBaseShape('biped', { detail: 3, maxVertices: 20000 }), /createBaseShape\(biped\): detail 3 would build about \d{5,} vertices, over maxVertices 20000; pass a smaller detail \(the cage is about \d+ vertices at detail 0\)/);
  const cageVertices = shapeAt('biped', 0).vertexCount;
  assert.doesNotThrow(() => createBaseShape('biped', { detail: 1, maxVertices: cageVertices * 4 + 100 }));
  assert.throws(() => createBaseShape('biped', { detail: 1, maxVertices: cageVertices * 2 }), /over maxVertices/);
});

test('a call far over the cap is refused from an estimate, before the cage is built', () => {
  const cageVertices = shapeAt('quadruped', 0).vertexCount;
  const refusedAt = performance.now();
  assert.throws(() => createBaseShape('quadruped', { detail: 3, maxVertices: 1000 }), /would build about (\d+) vertices/);
  const refusalMilliseconds = performance.now() - refusedAt;
  const message = (() => { try { createBaseShape('quadruped', { detail: 3, maxVertices: 1000 }); } catch (error) { return error.message; } return ''; })();
  const cageEstimate = Number(/the cage is about (\d+) vertices/.exec(message)?.[1]);
  assert.ok(Math.abs(cageEstimate - cageVertices) / cageVertices < 0.15, `estimated cage ${cageEstimate} against built ${cageVertices}`);
  assert.ok(refusalMilliseconds < 500, `refusal took ${refusalMilliseconds} ms; building the cage takes about a second`);
});

test('bad options name the option, what was passed and what to pass', () => {
  const refusals = [
    ['biped', { size: 0 }, /size was 0; pass a number from 0\.01 to 4/],
    ['biped', { size: 'tall' }, /size was "tall"; pass a number from 0\.01 to 4/],
    ['biped', { size: Number.NaN }, /size was NaN; pass a number/],
    ['biped', { detail: 4 }, /detail was 4; pass a whole number from 0 to 3/],
    ['biped', { detail: 1.5 }, /detail was 1\.5; pass a whole number from 0 to 3/],
    ['biped', { headScale: 3 }, /headScale was 3; pass a number from 0\.7 to 1\.5/],
    ['quadruped', { tailLength: 0 }, /tailLength was 0; pass a number from 0\.5 to 1\.5/],
    ['hand', { fingerLength: 5 }, /fingerLength was 5; pass a number from 0\.8 to 1\.2/],
    ['hand', { side: 'up' }, /side was "up"; pass left or right/],
    ['head', { side: 'left' }, /unknown option side; pass any of size, detail, maxVertices, jawWidth, noseSize/],
    ['head', { fingerLength: 1 }, /unknown option fingerLength/],
    ['head', { maxVertices: 5 }, /maxVertices was 5; pass a whole number from 100 to 1000000/],
    ['head', [], /options must be an object/],
    ['tail', {}, /unknown shape "tail"; pass one of head, bust, hand, biped, quadruped/],
  ];
  for (const [name, options, message] of refusals) assert.throws(() => createBaseShape(name, options), message, `${name} ${JSON.stringify(options)}`);
});
