import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sphere } from '../src/geometry.js';
import { createFurSimulation, furGuidePolylines, growFur, poseFur, readFur, stepFur } from '../src/hair-fur.js';
import { buildStrandRibbons, ribbonIndices, smoothStrands } from '../src/hair-ribbons.js';
import { loadFur } from '../src/mesh.js';
import { HAIR_TAG, addHairCode } from '../src/hair-shader.js';
import { IMPOSTOR_TAG } from '../src/impostor-shader.js';
import { materialTags } from '../src/shader-registry.js';
import { createFragmentShader, createVertexShader, depthFragmentShader, SHADER_FEATURES } from '../src/shaders.js';

const RADIUS = 0.1;

function ball(segments = 24, rings = 12) {
  const unitBall = sphere(segments, rings);
  return {
    positions: Float32Array.from(unitBall.positions, value => value * RADIUS),
    normals: unitBall.normals,
    indices: unitBall.indices,
  };
}

// Turn about Y by `angle`, squash Y by `squash`, then move by `offset`: a rigid turn plus a non-rigid deformation.
function posed(positions, angle, squash = 1, offset = [0, 0, 0]) {
  const out = new Float32Array(positions.length);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  for (let index = 0; index < positions.length; index += 3) {
    const [x, y, z] = [positions[index], positions[index + 1] * squash, positions[index + 2]];
    out[index] = cosine * x + sine * z + offset[0];
    out[index + 1] = y + offset[1];
    out[index + 2] = -sine * x + cosine * z + offset[2];
  }
  return out;
}

const transformPoint = (point, angle, squash, offset) => posed(Float32Array.from(point), angle, squash, offset);

function segmentLengths(points, strandCount, pointsPerStrand) {
  const lengths = [];
  for (let strand = 0; strand < strandCount; strand++) {
    for (let point = 1; point < pointsPerStrand; point++) {
      const base = (strand * pointsPerStrand + point) * 3;
      lengths.push(Math.hypot(points[base] - points[base - 3], points[base + 1] - points[base - 2], points[base + 2] - points[base - 1]));
    }
  }
  return lengths;
}

const FUR_OPTIONS = { guides: 60, children: 8, points: 6, length: [0.03, 0.05], curl: 0.1, frizz: 0.05, seed: 7 };

test('growFur gives the same bytes for the same seed and different bytes for another seed', () => {
  const surface = ball();
  const first = createFurSimulation(growFur(surface, FUR_OPTIONS), surface);
  const second = createFurSimulation(growFur(surface, FUR_OPTIONS), surface);
  const other = createFurSimulation(growFur(surface, { ...FUR_OPTIONS, seed: 8 }), surface);
  const bytes = simulation => Buffer.from(readFur(simulation).buffer);
  assert.equal(first.fur.strandCount, 60 * 9);
  assert.ok(bytes(first).equals(bytes(second)));
  assert.ok(!bytes(first).equals(bytes(other)));
});

test('raising children keeps the guides', () => {
  const surface = ball();
  const few = growFur(surface, { ...FUR_OPTIONS, children: 2 });
  const many = growFur(surface, { ...FUR_OPTIONS, children: 12 });
  assert.deepEqual(furGuidePolylines(few), furGuidePolylines(many));
});

test('guides keep their segment lengths under gravity, wind and a collider', () => {
  const surface = ball();
  const fur = growFur(surface, FUR_OPTIONS);
  const simulation = createFurSimulation(fur, surface, {
    stiffness: 0.05,
    fields: [{ type: 'wind', direction: [1, 0, 0], strength: 6 }],
    colliders: [{ kind: 'ball', center: [0, 0, 0], radius: RADIUS * 0.98 }],
  });
  const rest = segmentLengths(readFur(simulation), fur.guideCount, fur.pointsPerStrand);
  for (let frame = 0; frame < 90; frame++) stepFur(simulation, 1 / 30);
  const moved = segmentLengths(readFur(simulation), fur.guideCount, fur.pointsPerStrand);
  const worst = Math.max(...moved.map((length, index) => Math.abs(length - rest[index]) / rest[index]));
  assert.ok(worst < 1e-3, `worst segment length change ${worst}`);
  const restPoints = readFur(createFurSimulation(growFur(surface, FUR_OPTIONS), surface));
  const travel = Math.max(...Array.from(readFur(simulation), (value, index) => Math.abs(value - restPoints[index])));
  assert.ok(travel > 0.005, 'wind and gravity must move the hair');
});

test('every root stays on the surface when it turns, squashes and moves', () => {
  const surface = ball();
  const fur = growFur(surface, FUR_OPTIONS);
  const simulation = createFurSimulation(fur, surface, { fields: [{ type: 'wind', direction: [0, 0, 1], strength: 4 }] });
  const restRoots = [];
  const restPoints = readFur(simulation);
  for (let strand = 0; strand < fur.strandCount; strand++) restRoots.push(Array.from(restPoints.subarray(strand * 18, strand * 18 + 3)));
  const angle = Math.PI / 2;
  const squash = 0.8;
  const offset = [0.3, 0.1, -0.2];
  for (let frame = 1; frame <= 20; frame++) {
    const share = frame / 20;
    stepFur(simulation, 1 / 30, { positions: posed(surface.positions, angle * share, 1 + (squash - 1) * share, offset.map(value => value * share)) });
  }
  const points = readFur(simulation);
  let worst = 0;
  restRoots.forEach((root, strand) => {
    const expected = transformPoint(root, angle, squash, offset);
    for (let axis = 0; axis < 3; axis++) worst = Math.max(worst, Math.abs(points[strand * 18 + axis] - expected[axis]));
  });
  assert.ok(worst < 1e-5, `worst root drift ${worst} m`);
});

test('stiff fur turns with the head, children included', () => {
  const surface = ball();
  const fur = growFur(surface, FUR_OPTIONS);
  const simulation = createFurSimulation(fur, surface, { stiffness: 1, gravity: [0, 0, 0] });
  const restPoints = readFur(simulation);
  const angle = Math.PI / 3;
  stepFur(simulation, 1 / 30, { positions: posed(surface.positions, angle) });
  const expected = posed(restPoints, angle);
  const worst = Math.max(...Array.from(readFur(simulation), (value, index) => Math.abs(value - expected[index])));
  assert.ok(worst < 1e-4, `worst point drift ${worst} m`);
});

test('poseFur carries the groomed shape onto a pose without stepping, and leaves it alone when told to', () => {
  const surface = ball();
  const fur = growFur(surface, FUR_OPTIONS);
  const simulation = createFurSimulation(fur, surface);
  const groomed = Float64Array.from(simulation.state.rest);
  const hair = Float64Array.from(simulation.state.positions);
  const angle = Math.PI / 3;
  const turnedSurface = posed(surface.positions, angle);
  assert.equal(poseFur(simulation, turnedSurface, { goals: false }), simulation);
  assert.equal(simulation.surfacePositions, turnedSurface);
  assert.deepEqual(simulation.state.rest, groomed);
  poseFur(simulation, turnedSurface);
  const expected = posed(groomed, angle);
  const worst = Math.max(...Array.from(simulation.state.rest, (value, index) => Math.abs(value - expected[index])));
  assert.ok(worst < 1e-6, `worst groomed point drift ${worst} m`);
  // Only the shape the hair is pulled toward moves: the hair itself waits for a step.
  assert.deepEqual(simulation.state.positions, hair);
  assert.equal(simulation.state.time, 0);
  assert.throws(() => poseFur({}, turnedSurface), /poseFur needs the simulation that createFurSimulation returned/);
  assert.throws(() => poseFur(simulation, new Float32Array(9)), /same \d+ vertices as the rest surface/);
});

test('fur options and inputs out of bounds throw errors that name the fix', () => {
  const surface = ball();
  assert.throws(() => growFur(surface, { guides: 2000 }), /Fur guides must be a whole number from 1 to 1024/);
  assert.throws(() => growFur(surface, { guides: 1000, children: 60 }), /limit is 50000\. Lower guides or children/);
  assert.throws(() => growFur(surface, { points: 2 }), /points per strand must be a whole number from 3 to 32/);
  assert.throws(() => growFur(surface, { length: [0.1, 0.05] }), /longest length/);
  assert.throws(() => growFur(surface, { length: 'long' }), /Fur length must be metres or \[shortest, longest\] metres; found "long"/);
  assert.throws(() => growFur(null), /Fur surface must be \{ positions, normals, indices \} in world space/);
  assert.throws(() => growFur(surface, { comb: [0, 1] }), /comb direction must be 3 finite numbers/);
  assert.throws(() => growFur({ positions: new Float32Array(3), normals: new Float32Array(3), indices: [0, 0, 0] }), /3 to 500000 vertices/);
  const fur = growFur(surface, FUR_OPTIONS);
  assert.throws(() => createFurSimulation(fur, surface, { rootMotion: () => ({}) }), /pass posed positions to stepFur/);
  const simulation = createFurSimulation(fur, surface);
  assert.throws(() => stepFur(simulation, 1 / 30, { positions: new Float32Array(9) }), /same \d+ vertices as the rest surface/);
  assert.throws(() => stepFur(simulation, 1), /dt \(seconds\) must be a number from/);
  const strand = new Float32Array(12);
  assert.throws(() => buildStrandRibbons(strand, 0, 4, { eye: [0, 0, 1] }), /Ribbon strandCount must be a whole number from 1 to 50000; found 0/);
  assert.throws(() => buildStrandRibbons(strand, 4, 1, { eye: [0, 0, 1] }), /Ribbon pointsPerStrand must be a whole number from 2 to 64; found 1/);
  assert.throws(() => buildStrandRibbons(strand, 2, 4, { eye: [0, 0, 1] }), /Ribbon points must hold 24 numbers \(strands times points times 3\); found 12/);
  assert.throws(() => growFur(surface, { skinClearance: 0.2 }), /skinClearance \(metres above the skin, or null to let strands pass it\) must be a number from 0 to 0\.05/);
});

// How far the deepest point of the given strands sits below the ball's skin, in metres (0 when none is inside).
function deepestInBall(points, firstStrand, endStrand, pointsPerStrand) {
  let deepest = 0;
  for (let index = firstStrand * pointsPerStrand; index < endStrand * pointsPerStrand; index++) {
    deepest = Math.max(deepest, RADIUS - Math.hypot(points[index * 3], points[index * 3 + 1], points[index * 3 + 2]));
  }
  return deepest;
}

// The fur is blown from +X, so the strands on that side are pushed into the ball. The ball is fine enough that its
// flat triangles sit less than half a millimetre inside the round skin the depth is measured from.
function blownFur(skinClearance) {
  const surface = ball(48, 24);
  const fur = growFur(surface, { ...FUR_OPTIONS, guides: 120, comb: [0, -1, 0], combAmount: 0.6, ...(skinClearance === undefined ? {} : { skinClearance }) });
  const simulation = createFurSimulation(fur, surface, { stiffness: 0.03, fields: [{ type: 'wind', direction: [-1, 0, 0], strength: 30 }] });
  const rest = segmentLengths(readFur(simulation), fur.guideCount, fur.pointsPerStrand);
  let deepestGuide = 0;
  let deepestChild = 0;
  for (let frame = 0; frame < 45; frame++) {
    stepFur(simulation, 1 / 30);
    const points = readFur(simulation);
    deepestGuide = Math.max(deepestGuide, deepestInBall(points, 0, fur.guideCount, fur.pointsPerStrand));
    deepestChild = Math.max(deepestChild, deepestInBall(points, fur.guideCount, fur.strandCount, fur.pointsPerStrand));
  }
  const moved = segmentLengths(readFur(simulation), fur.guideCount, fur.pointsPerStrand);
  const stretch = Math.max(...moved.map((length, index) => Math.abs(length - rest[index]) / rest[index]));
  return { deepestGuide, deepestChild, stretch };
}

test('fur blown against the skin stays outside it, with no collider, and keeps its lengths', () => {
  const kept = blownFur();
  assert.ok(kept.deepestGuide < 0.001, `deepest guide point ${kept.deepestGuide} m inside`);
  assert.ok(kept.deepestChild < 0.001, `deepest child point ${kept.deepestChild} m inside`);
  assert.ok(kept.stretch < 1e-3, `worst segment length change ${kept.stretch}`);
  const free = blownFur(null);
  assert.ok(free.deepestGuide > 0.008, `without skinClearance the wind must push guides in; deepest ${free.deepestGuide} m`);
  assert.ok(free.deepestChild > 0.008, `without skinClearance the wind must push children in; deepest ${free.deepestChild} m`);
});

test('children carry the shape of far guides around the curve of the skin', () => {
  const surface = ball(48, 24);
  // Six guides on a whole ball stand straight out and are up to a quarter turn away from the children that copy them.
  const options = { guides: 6, children: 40, points: 4, length: 0.04, spread: 0, combAmount: 0, combRoot: 0, curl: 0, frizz: 0, clump: 0, lengthVariation: 0, seed: 3 };
  const fur = growFur(surface, options);
  const points = readFur(createFurSimulation(fur, surface, { gravity: [0, 0, 0] }));
  let leastUpright = 1;
  let shortest = Infinity;
  for (let strand = fur.guideCount; strand < fur.strandCount; strand++) {
    const root = Array.from(points.subarray(strand * 12, strand * 12 + 3));
    const tip = Array.from(points.subarray(strand * 12 + 9, strand * 12 + 12));
    const reach = tip.map((value, axis) => value - root[axis]);
    const length = Math.hypot(...reach);
    const outward = (reach[0] * root[0] + reach[1] * root[1] + reach[2] * root[2]) / (length * Math.hypot(...root));
    leastUpright = Math.min(leastUpright, outward);
    shortest = Math.min(shortest, length);
  }
  assert.ok(leastUpright > 0.999, `a child leans ${Math.acos(leastUpright)} radians off its own skin normal`);
  assert.ok(shortest > 0.0399, `a child is ${shortest} m long instead of 0.04`);
});

test('fur on flat skin stays above the plane of its triangle', () => {
  const surface = {
    positions: new Float32Array([-0.1, 0, -0.1, 0.1, 0, -0.1, 0.1, 0, 0.1, -0.1, 0, 0.1]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: [0, 2, 1, 0, 3, 2],
  };
  // Fur whose roots lean lies closest to the skin, so the wind has the least way to push it before it touches.
  for (const combRoot of [0, 0.25, 0.5, 1]) {
    const fur = growFur(surface, { ...FUR_OPTIONS, guides: 40, combRoot });
    const simulation = createFurSimulation(fur, surface, { stiffness: 0.03, fields: [{ type: 'wind', direction: [0.3, -1, 0], strength: 30 }] });
    let lowest = Infinity;
    for (let frame = 0; frame < 30; frame++) {
      stepFur(simulation, 1 / 30);
      const points = readFur(simulation);
      for (let index = 1; index < points.length; index += 3) lowest = Math.min(lowest, points[index]);
    }
    assert.ok(lowest > -0.0001, `with combRoot ${combRoot} the lowest point is ${lowest} m`);
  }
});

test('ribbons face the camera, carry the strand tangent and taper to the tip', () => {
  const points = new Float32Array([0, 0, 0, 0, 0.5, 0, 0, 1, 0]);
  const geometry = buildStrandRibbons(points, 1, 3, { eye: [0, 0.5, 5], rootWidth: 0.01, tipWidth: 0.002 });
  assert.equal(geometry.positions.length, 3 * 2 * 3);
  assert.deepEqual(Array.from(geometry.normals.subarray(0, 3)), [0, 1, 0]);
  assert.ok(Math.abs(geometry.positions[3] - geometry.positions[0] - 0.01) < 1e-6, 'the root is rootWidth wide, across the view');
  assert.equal(geometry.positions[2], 0, 'a ribbon seen head on spreads sideways, not toward the camera');
  assert.ok(Math.abs(geometry.positions[15] - geometry.positions[12] - 0.002) < 1e-6, 'the tip is tipWidth wide');
  assert.deepEqual(Array.from(ribbonIndices(1, 3)), [0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4]);
  assert.ok(ribbonIndices(1, 3) instanceof Uint32Array, 'sparse fur gets 32-bit indices too, which the renderer draws as UNSIGNED_INT (#4262)');
  const moved = Float32Array.from(points, (value, index) => (index % 3 === 0 ? value + 1 : value));
  const again = buildStrandRibbons(moved, 1, 3, { eye: [0, 0.5, 5], rootWidth: 0.01, tipWidth: 0.002 }, geometry);
  assert.notEqual(again, geometry, 'a new geometry object, so the renderer uploads the moved strands');
  assert.equal(again.positions, geometry.positions, 'the arrays are reused');
  assert.ok(again.positions[0] > 0.99, 'the ribbon moved with its strand');
  assert.throws(() => buildStrandRibbons(points, 1, 3, {}), /Ribbon eye must be the camera position/);
  assert.throws(() => buildStrandRibbons(points, 2, 3, { eye: [0, 0, 5] }), /must hold 18 numbers/);
  assert.throws(() => buildStrandRibbons(points, 1, 3, { eye: [0, 0, 5], tipColor: [2, 0, 0] }), /tipColor must be 3 numbers from 0 to 1/);
});

test('the hair material tag adds its own shading to the main fragment shader and to no other source', () => {
  assert.equal(materialTags.hair, HAIR_TAG);
  const taken = Object.entries(materialTags).filter(([name, value]) => name !== 'hair' && value === HAIR_TAG);
  assert.deepEqual(taken, [], 'no other tag has the same number');
  assert.notEqual(HAIR_TAG, IMPOSTOR_TAG);
  const plain = createFragmentShader([]);
  assert.doesNotMatch(plain, /hairRadiance/, 'the core shader carries none of it');
  for (const source of [plain, createFragmentShader(SHADER_FEATURES)]) {
    const withHair = addHairCode(source);
    assert.match(withHair, /if \(surface\.w == 14\.0\) \{\s+vec3 hairColor = displayRadiance\(hairRadiance\(color, roughness\) \+ emission\);/);
    const main = withHair.lastIndexOf('void main() {');
    assert.ok(withHair.indexOf('vec3 hairRadiance(') < main, 'the functions are declared before main');
    assert.ok(withHair.indexOf('hairColor') > withHair.indexOf('roughness = clamp(roughness, 0.075, 1.0);', main), 'the branch runs after the surface values are read');
    assert.ok(withHair.indexOf('hairColor') < withHair.indexOf('vec3 specularNormal = normal;'), 'and before the surface shading');
    assert.equal(addHairCode(withHair), withHair, 'a second pass adds nothing');
    assert.equal(withHair.length - source.length, addHairCode(plain).length - plain.length);
  }
  assert.equal(addHairCode(createVertexShader([])), createVertexShader([]));
  assert.equal(addHairCode(depthFragmentShader), depthFragmentShader);
});

test('a matt coat has a broad dim white highlight and only smooth hair a sharp one', () => {
  const source = addHairCode(createFragmentShader([]));
  const narrowest = /float lobeWidth = max\(roughness \* roughness, ([\d.]+)\);/.exec(source);
  const reflected = /vec3 specular = vec3\(([\d.]+)\) \* specularR \+ color \* /.exec(source);
  assert.ok(narrowest && reflected, 'the lobe is as wide as the roughness squared and the white lobe has one weight');
  assert.match(source, /float exponentR = 1\.0 \/ \(lobeWidth \* lobeWidth\);/);
  assert.match(source, /strandSpecular\(normalize\(tangent - across \* 0\.08\), halfway, exponentR\) \* sqrt\(exponentR \/ \(2\.0 \* PI\)\)/);
  // The brightest the white lobe gets for one unit of light: its weight times the peak of a Gaussian of that width.
  const peak = roughness => Number(reflected[1]) / (Math.max(roughness * roughness, Number(narrowest[1])) * Math.sqrt(2 * Math.PI));
  const darkCoatDiffuse = 0.07 / Math.PI;
  assert.ok(peak(0.85) < darkCoatDiffuse / 3, `a matt coat's highlight (${peak(0.85)}) stays well under the diffuse light of a dark coat`);
  assert.ok(peak(0.3) > darkCoatDiffuse * 2, `smooth hair's highlight (${peak(0.3)}) shows as a white streak`);
  assert.ok(peak(0.5) > peak(0.7) && peak(0.7) > peak(0.85) && peak(0.85) > peak(1), 'and it dims as the roughness rises');
  assert.equal(peak(0.05), peak(0.15), 'the lobe never gets narrower than its least width');
  assert.ok(Number(reflected[1]) <= 0.0461 / 4 + 1e-4, 'the white lobe carries no more than the cuticle reflects toward one side');
});

test('a density map leaves skin bare and a length map shortens the fur', () => {
  const surface = ball();
  const vertexCount = surface.positions.length / 3;
  const upperHalf = Float32Array.from({ length: vertexCount }, (_, vertex) => (surface.positions[vertex * 3 + 1] > 0 ? 1 : 0));
  const bare = growFur(surface, { guides: 80, children: 6, seed: 3, density: upperHalf });
  for (const strand of [...bare.guides, ...bare.children]) {
    const corners = [0, 1, 2].map(corner => surface.positions[surface.indices[strand.face * 3 + corner] * 3 + 1]);
    assert.ok(Math.max(...corners) > 0, 'no strand grows on a triangle whose density is 0 at every corner');
  }
  const options = { guides: 60, children: 0, seed: 3, length: 0.05, spread: 0, combAmount: 0, lengthVariation: 0 };
  const full = growFur(surface, options);
  const short = growFur(surface, { ...options, lengthMap: new Float32Array(vertexCount).fill(0.4) });
  const strandLength = guide => segmentLengths(Float32Array.from(guide.polyline.flat()), 1, guide.polyline.length).reduce((sum, value) => sum + value, 0);
  full.guides.forEach((guide, index) => {
    assert.ok(Math.abs(strandLength(guide) - 0.05) < 1e-6);
    assert.ok(Math.abs(strandLength(short.guides[index]) - 0.02) < 1e-6, 'a length map of 0.4 gives 0.4 of the length');
  });
  assert.throws(() => growFur(surface, { density: [1, 0] }), /Fur density must hold one number from 0 to 1 per surface vertex/);
  assert.throws(() => growFur(surface, { lengthMap: new Float32Array(vertexCount).fill(2) }), /Fur lengthMap at vertex 0 must be from 0 to 1; found 2/);
});

test('wind that changes from step to step moves the fur and keeps the roots', () => {
  const surface = ball();
  const still = createFurSimulation(growFur(surface, { guides: 40, children: 4, seed: 9 }), surface, { stiffness: 0.05 });
  const blown = createFurSimulation(growFur(surface, { guides: 40, children: 4, seed: 9 }), surface, { stiffness: 0.05 });
  for (let step = 0; step < 30; step++) {
    stepFur(still, 1 / 60);
    stepFur(blown, 1 / 60, { fields: [{ type: 'wind', direction: [1, 0, 0], strength: 4 + step }] });
  }
  const stillPoints = readFur(still);
  const blownPoints = readFur(blown);
  let pushed = 0;
  for (let strand = 0; strand < still.fur.strandCount; strand++) {
    const root = strand * still.fur.pointsPerStrand * 3;
    const tip = root + (still.fur.pointsPerStrand - 1) * 3;
    assert.equal(blownPoints[root], stillPoints[root]);
    pushed += blownPoints[tip] - stillPoints[tip];
  }
  assert.ok(pushed / still.fur.strandCount > 0.002, 'the tips lean downwind by more than 2 mm on average');
  assert.throws(() => stepFur(blown, 1 / 60, { fields: [{ kind: 'wind' }] }), /unknown fields: kind/);
});

test('smoothStrands rounds a strand through its own points', () => {
  const corner = Float32Array.from([0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 2, 0]);
  const smooth = smoothStrands(corner, 1, 4, 3);
  assert.equal(smooth.pointsPerStrand, 10);
  for (let point = 0; point < 4; point++) {
    assert.deepEqual(Array.from(smooth.points.subarray(point * 9, point * 9 + 3)), Array.from(corner.subarray(point * 3, point * 3 + 3)));
  }
  const between = Array.from(smooth.points.subarray(3 * 4, 3 * 4 + 3));
  assert.ok(between[0] > 0 && between[0] < 0.5 && between[1] > 0.9, 'the corner is cut by a curve, not a straight chord');
  assert.throws(() => smoothStrands(corner, 1, 4, 9), /Strand subdivisions must be a whole number from 1 to 8; found 9/);
});

test('loadFur gives the fur, ribbon and GPU functions', async () => {
  const fur = await loadFur();
  for (const name of ['growFur', 'createFurSimulation', 'stepFur', 'poseFur', 'readFur', 'smoothStrands', 'buildStrandRibbons', 'createFurRibbons', 'createFurSolver', 'furShareAtDistance']) assert.equal(typeof fur[name], 'function', name);
});

function combedTips(options) {
  const fur = growFur(ball(), { guides: 40, children: 0, points: 6, length: 0.03, spread: 0, combAmount: 0.4, seed: 7, ...options });
  return furGuidePolylines(fur).map(polyline => ({ root: polyline[0], tip: polyline.at(-1) }));
}

test('a comb map paints where the fur lies toward, vertex by vertex, and how flat', () => {
  const surface = ball();
  const vertexCount = surface.positions.length / 3;
  const everywhere = direction => Float32Array.from({ length: vertexCount * 3 }, (_, index) => direction[index % 3]);
  const options = { guides: 40, children: 3, points: 6, length: 0.03, combAmount: 0.4, seed: 7 };
  // The same direction on every vertex is the one comb of the whole coat, and a zero direction keeps that comb.
  assert.deepEqual(furGuidePolylines(growFur(surface, { ...options, comb: [1, 0, 0], combMap: everywhere([1, 0, 0]) })), furGuidePolylines(growFur(surface, { ...options, comb: [1, 0, 0] })));
  assert.deepEqual(furGuidePolylines(growFur(surface, { ...options, comb: [0, 0, 1], combMap: everywhere([1, 0, 0]) })), furGuidePolylines(growFur(surface, { ...options, comb: [1, 0, 0] })));
  assert.deepEqual(furGuidePolylines(growFur(surface, { ...options, comb: [1, 0, 0], combMap: everywhere([0, 0, 0]) })), furGuidePolylines(growFur(surface, { ...options, comb: [1, 0, 0] })));

  // Fur on the +X half combed toward +Z and on the other half toward -Z: every tip leans the way its side was painted.
  const split = new Float32Array(vertexCount * 3);
  for (let vertex = 0; vertex < vertexCount; vertex++) split[vertex * 3 + 2] = surface.positions[vertex * 3] > 0 ? 1 : -1;
  const straight = combedTips({ combAmount: 0 });
  let judged = 0;
  combedTips({ combMap: split }).forEach(({ root, tip }, guide) => {
    assert.deepEqual(root, straight[guide].root);
    if (Math.abs(root[0]) < 0.03 || Math.abs(root[2]) > 0.07) return;
    judged++;
    assert.ok((tip[2] - straight[guide].tip[2]) * Math.sign(root[0]) > 0.002, `root ${root} leans ${tip[2] - straight[guide].tip[2]} along Z`);
  });
  assert.ok(judged > 10);

  // A longer painted direction lies flatter: the tips end closer to the skin, and no flatter than combAmount 1.
  const meanHeight = tips => tips.reduce((sum, { tip }) => sum + Math.hypot(...tip) - RADIUS, 0) / tips.length;
  const loose = meanHeight(combedTips({ combMap: everywhere([0, 1, 0]) }));
  const flat = meanHeight(combedTips({ combMap: everywhere([0, 2, 0]) }));
  const flattest = meanHeight(combedTips({ combMap: everywhere([0, 10, 0]) }));
  assert.ok(flat < loose - 0.002, `length 2 ends ${flat} above the skin, length 1 ${loose}`);
  assert.equal(flattest, meanHeight(combedTips({ comb: [0, 1, 0], combAmount: 1 })));

  assert.throws(() => growFur(surface, { combMap: new Float32Array(vertexCount) }), /Fur combMap must hold one direction \[x, y, z\] per surface vertex/);
  assert.throws(() => growFur(surface, { combMap: 'up' }), /Fur combMap must hold one direction/);
  const tooLong = everywhere([0, 11, 0]);
  assert.throws(() => growFur(surface, { combMap: tooLong }), /Fur combMap number 1 must be from -10 to 10; found 11/);
  tooLong[1] = NaN;
  assert.throws(() => growFur(surface, { combMap: tooLong }), /Fur combMap number 1 must be from -10 to 10; found NaN/);
});

test('combRoot leans the root of a strand along the comb, so the fur lies along the skin instead of standing on it', () => {
  const grown = options => furGuidePolylines(growFur(ball(), { guides: 60, children: 0, points: 6, length: 0.03, spread: 0, comb: [0, 1, 0], combAmount: 0.4, lengthVariation: 0, seed: 7, ...options }));
  assert.deepEqual(grown({ combRoot: 0.5 }), grown({}), 'the default leans the roots half way');
  // How steeply the first segment leaves the skin: 1 is straight out, 0 along it. Judged away from the two poles of the
  // comb, where the skin faces along it and there is no way to lean.
  const rise = polyline => (Math.hypot(...polyline[1]) - Math.hypot(...polyline[0])) / Math.hypot(...polyline[1].map((value, axis) => value - polyline[0][axis]));
  const judged = polyline => Math.abs(polyline[0][1]) < RADIUS * 0.6;
  const meanRise = polylines => polylines.filter(judged).reduce((sum, polyline) => sum + rise(polyline), 0) / polylines.filter(judged).length;
  const meanTipHeight = polylines => polylines.filter(judged).reduce((sum, polyline) => sum + Math.hypot(...polyline.at(-1)) - Math.hypot(...polyline[0]), 0) / polylines.filter(judged).length;
  const upright = grown({ combRoot: 0 });
  const half = grown({ combRoot: 0.5 });
  const lying = grown({ combRoot: 1 });
  assert.ok(upright.filter(judged).length > 20);
  assert.ok(meanRise(upright) > 0.95, `upright fur leaves the skin at ${meanRise(upright)}`);
  assert.ok(meanRise(half) < 0.85 && meanRise(half) > 0.4, `half leaning fur leaves the skin at ${meanRise(half)}`);
  assert.ok(meanRise(lying) < 0.1, `lying fur leaves the skin at ${meanRise(lying)}`);
  assert.ok(meanTipHeight(lying) < meanTipHeight(half) && meanTipHeight(half) < meanTipHeight(upright), 'the more the root leans, the closer to the skin the tips end');
  // The roots stay where they were, every strand keeps its length and leans the way of the comb.
  lying.forEach((polyline, guide) => {
    assert.deepEqual(polyline[0], upright[guide][0]);
    if (judged(polyline)) assert.ok(polyline.at(-1)[1] > polyline[0][1], `strand ${guide} lies toward +Y`);
  });
  // Skin that faces along the comb gives no way to lean: the strand leaves straight out, here down from a ceiling.
  const ceiling = { positions: new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0, 0.1]), normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0]), indices: new Uint32Array([0, 1, 2]) };
  for (const polyline of furGuidePolylines(growFur(ceiling, { guides: 8, children: 0, points: 4, length: 0.03, spread: 0, comb: [0, -1, 0], combAmount: 0.4, combRoot: 1, lengthVariation: 0, seed: 2 }))) {
    assert.ok(Math.abs(polyline.at(-1)[1] + 0.03) < 1e-6, `a strand under a ceiling ends at ${polyline.at(-1)}`);
  }
  assert.throws(() => growFur(ball(), { combRoot: 1.5 }), /Fur combRoot \(0 leaves the skin straight out to 1 leaving it along comb\)/);
});
