import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData } from '../src/mesh-data.js';
import { editMesh, loadParticleExplode, validateTopology } from '../src/mesh.js';
import { createParticleLaunches } from '../src/particles.js';

const { explodeMesh, particlesToMesh, particlesToInstances, nearestParticles, EXPLODE_LIMITS } = await loadParticleExplode();

const NO_FORCES = { gravity: [0, 0, 0], wind: [0, 0, 0], drag: 0 };

// Two unit squares side by side that share the edge x = 1: face 0 has its centre at (0.5, 0.5), face 1 at (1.5, 0.5).
function strip() {
  return createMeshData({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0, 2, 1, 0]),
    faceOffsets: new Uint32Array([0, 4, 8]),
    cornerVertices: new Uint32Array([0, 1, 4, 3, 1, 2, 5, 4]),
  });
}

// Launch values written by hand so every number in a test is exact: no gravity, no drag, constant velocity.
function launchesOf(particles) {
  const count = particles.length;
  const launches = {
    count,
    birth: Float64Array.from(particles, particle => particle.birth ?? 0),
    life: Float64Array.from(particles, particle => particle.life ?? 100),
    origin: Float64Array.from(particles.flatMap(particle => particle.origin)),
    velocity: Float64Array.from(particles.flatMap(particle => particle.velocity ?? [0, 0, 0])),
    size: Float64Array.from(particles, particle => particle.size ?? 1),
    spinAxis: Float64Array.from(particles.flatMap(particle => particle.spinAxis ?? [0, 1, 0])),
    spinRate: Float64Array.from(particles, particle => particle.spinRate ?? 0),
    spinStart: Float64Array.from(particles, particle => particle.spinStart ?? 0),
    hasSpin: particles.some(particle => particle.spinRate),
    stop: Infinity,
    landing: new Float64Array(count).fill(Infinity),
  };
  return { launches, forces: NO_FORCES, scaleMode: 'constant' };
}

function close(actual, expected, tolerance = 1e-5) {
  assert.equal(actual.length, expected.length);
  for (let index = 0; index < expected.length; index++) assert.ok(Math.abs(actual[index] - expected[index]) <= tolerance, `index ${index}: ${actual[index]} vs ${expected[index]}`);
}

function snapshot(value) {
  return JSON.stringify(value, (key, entry) => ArrayBuffer.isView(entry) ? [...entry] : entry);
}

function vertexOf(mesh, index) {
  return [...mesh.positions.subarray(index * 3, index * 3 + 3)];
}

const TWO_PARTICLES = [
  { origin: [0, 0, 0], velocity: [0, 2, 0] },
  { origin: [2, 0, 0], velocity: [0, 0, 4] },
];

test('each face of a quad moves by the offset of the particle nearest to it', () => {
  const exploded = explodeMesh(strip(), launchesOf(TWO_PARTICLES), { time: 0.5 });
  assert.equal(exploded.faceCount, 2);
  assert.equal(exploded.vertexCount, 8);
  close([...exploded.positions.subarray(0, 12)], [0, 1, 0, 1, 1, 0, 1, 2, 0, 0, 2, 0]);
  close([...exploded.positions.subarray(12, 24)], [1, 0, 2, 2, 0, 2, 2, 1, 2, 1, 1, 2]);
  assert.equal(validateTopology(editMesh(exploded)).faces, 2);
});

test('a flipped velocity moves the face the other way', () => {
  const flipped = TWO_PARTICLES.map(particle => ({ ...particle, velocity: particle.velocity.map(value => -value) }));
  const exploded = explodeMesh(strip(), launchesOf(flipped), { time: 0.5 });
  assert.deepEqual(vertexOf(exploded, 0), [0, -1, 0]);
  assert.deepEqual(vertexOf(exploded, 4), [1, 0, -2]);
});

test('a piece whose particle is not born yet stays where it was', () => {
  const late = [TWO_PARTICLES[0], { ...TWO_PARTICLES[1], birth: 1 }];
  const exploded = explodeMesh(strip(), launchesOf(late), { time: 0.5 });
  assert.deepEqual(vertexOf(exploded, 0), [0, 1, 0]);
  assert.deepEqual(vertexOf(exploded, 4), [1, 0, 0]);
  const later = explodeMesh(strip(), launchesOf(late), { time: 1.5 });
  close(vertexOf(later, 4), [1, 0, 2]);
});

test('a piece starts to move at the birth of its own particle, not at time 0', () => {
  const exploded = explodeMesh(strip(), launchesOf([{ ...TWO_PARTICLES[0], birth: 2 }, TWO_PARTICLES[1]]), { time: 2.5 });
  close(vertexOf(exploded, 0), [0, 1, 0]);
});

test('dead pieces are dropped by default and kept where the particle died with dead: keep', () => {
  const mortal = launchesOf([{ ...TWO_PARTICLES[0], life: 1 }, TWO_PARTICLES[1]]);
  const dropped = explodeMesh(strip(), mortal, { time: 3 });
  assert.equal(dropped.faceCount, 1);
  close(vertexOf(dropped, 0), [1, 0, 12]);
  const kept = explodeMesh(strip(), mortal, { time: 3, dead: 'keep' });
  assert.equal(kept.faceCount, 2);
  close(vertexOf(kept, 0), [0, 2, 0]);
});

test('spin turns a piece about its own centre by the angle since birth', () => {
  const quarterTurnPerSecond = Math.PI / 2;
  const spinning = launchesOf([{ origin: [0, 0, 0], spinAxis: [0, 0, 1], spinRate: quarterTurnPerSecond, spinStart: 0.7 }, { origin: [9, 9, 9] }]);
  const turned = explodeMesh(strip(), spinning, { time: 1 });
  close(vertexOf(turned, 0), [1, 0, 0]);
  close(vertexOf(turned, 2), [0, 1, 0]);
  const still = explodeMesh(strip(), spinning, { time: 1, spin: false });
  close(vertexOf(still, 0), [0, 0, 0]);
});

test('the shrink scale mode shrinks a piece about its centre over the particle life', () => {
  const shrinking = { ...launchesOf([{ origin: [0, 0, 0], life: 2 }, { origin: [9, 9, 9] }]), scaleMode: 'shrink' };
  const half = explodeMesh(strip(), shrinking, { time: 1 });
  close(vertexOf(half, 0), [0.25, 0.25, 0]);
});

test('face islands carry faces that share vertices together; a tie goes to the lowest particle index', () => {
  const islands = explodeMesh(strip(), launchesOf(TWO_PARTICLES), { time: 0.5, pieces: 'islands' });
  assert.equal(islands.faceCount, 2);
  assert.equal(islands.vertexCount, 6);
  close([...islands.positions], [0, 1, 0, 1, 1, 0, 1, 2, 0, 0, 2, 0, 2, 1, 0, 2, 2, 0]);
  assert.equal(validateTopology(editMesh(islands)).faces, 2);
});

test('a particle at the same distance as another never changes the owner between runs', () => {
  const origins = new Float64Array([1, 1, 1, 1, 1, 1, 1, 1, 1]);
  const owner = nearestParticles(origins, 3, new Float64Array([0, 0, 0, 5, 5, 5]), 2);
  assert.deepEqual([...owner], [0, 0]);
});

test('the nearest particle matches a brute force search on random points', () => {
  let state = 12345;
  const random = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  const origins = Float64Array.from({ length: 300 * 3 }, () => random() * 10 - 5);
  const queries = Float64Array.from({ length: 500 * 3 }, () => random() * 16 - 8);
  const fast = nearestParticles(origins, 300, queries, 500);
  for (let query = 0; query < 500; query++) {
    let best = -1;
    let bestDistance = Infinity;
    for (let particle = 0; particle < 300; particle++) {
      const distance = [0, 1, 2].reduce((sum, axis) => sum + (origins[particle * 3 + axis] - queries[query * 3 + axis]) ** 2, 0);
      if (distance < bestDistance) {
        best = particle;
        bestDistance = distance;
      }
    }
    assert.equal(fast[query], best, `query ${query}`);
  }
});

test('the nearest particle search stays near linear for 4000 particles and 20000 faces', () => {
  let state = 99;
  const random = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  const origins = Float64Array.from({ length: 4000 * 3 }, () => random() * 20);
  const queries = Float64Array.from({ length: 20000 * 3 }, () => random() * 20);
  const started = performance.now();
  nearestParticles(origins, 4000, queries, 20000);
  const elapsed = performance.now() - started;
  // About 10 ms on the development machine and up to 40 times that on a CI runner with coverage on; the bound only catches a search that stopped being near linear.
  assert.ok(elapsed < 6000, `search took ${elapsed.toFixed(1)} ms`);
});

test('explodeMesh leaves its inputs untouched and gives the same bytes twice', () => {
  const mesh = strip();
  const particles = launchesOf(TWO_PARTICLES);
  const meshBefore = snapshot(mesh);
  const particlesBefore = snapshot(particles);
  const first = explodeMesh(mesh, particles, { time: 0.75 });
  const second = explodeMesh(mesh, particles, { time: 0.75 });
  assert.equal(snapshot(mesh), meshBefore);
  assert.equal(snapshot(particles), particlesBefore);
  assert.equal(snapshot(first), snapshot(second));
});

test('a recipe-style system from createParticleLaunches carries faces along its closed-form path', () => {
  const forces = { gravity: [0, -10, 0], wind: [0, 0, 0], drag: 0 };
  const launches = createParticleLaunches({
    count: 1, seed: 3, emitter: { shape: 'point', position: [0, 0, 0] }, lifetime: [50, 50], speed: [4, 4],
    direction: [0, 1, 0], spreadRadians: 0, size: [1, 1], forces,
  });
  const exploded = explodeMesh(strip(), { launches, forces }, { time: 1 });
  close(vertexOf(exploded, 0), [0, 4 - 5, 0], 1e-4);
});

test('explodeMesh refuses bad input with an error that names the value and what to pass', () => {
  const particles = launchesOf(TWO_PARTICLES);
  assert.throws(() => explodeMesh({}, particles), /needs a mesh from createMeshData/);
  assert.throws(() => explodeMesh(strip(), {}), /needs particles like \{ launches/);
  assert.throws(() => explodeMesh(strip(), particles, { pieces: 'edges' }), /pieces must be one of faces, islands, got "edges"/);
  assert.throws(() => explodeMesh(strip(), particles, { dead: 'hide' }), /dead must be one of drop, keep, got "hide"/);
  assert.throws(() => explodeMesh(strip(), particles, { time: NaN }), /time must be a finite number/);
  assert.throws(() => explodeMesh(strip(), particles, { maxVertices: 4 }), /makes 8 vertices, over the limit of 4/);
  assert.throws(() => explodeMesh(strip(), { ...particles, launches: { ...particles.launches, origin: new Float64Array(3) } }), /launches\.origin needs 6 numbers/);
  assert.throws(() => explodeMesh(strip(), { ...particles, scaleMode: 'bounce' }), /scaleMode must be one of/);
  assert.throws(() => explodeMesh(strip(), launchesOf([{ origin: [0, 0, 0], life: 1 }]), { time: 5 }), /every particle is dead/);
});

test('explodeMesh refuses more faces than the piece limit and more particles than the particle limit', () => {
  const faceCount = EXPLODE_LIMITS.maxPieces + 1;
  const huge = createMeshData({
    positions: Float32Array.from({ length: faceCount * 9 }, (unused, index) => (index % 9 === 3 || index % 9 === 7 ? 1 : 0) + Math.floor(index / 9) * 2),
    faceOffsets: Uint32Array.from({ length: faceCount + 1 }, (unused, index) => index * 3),
    cornerVertices: Uint32Array.from({ length: faceCount * 3 }, (unused, index) => index),
  });
  assert.throws(() => explodeMesh(huge, launchesOf(TWO_PARTICLES)), /at most 20000 faces, got 20001/);
  const crowd = launchesOf(Array.from({ length: EXPLODE_LIMITS.maxParticles + 1 }, () => ({ origin: [0, 0, 0] })));
  assert.throws(() => explodeMesh(strip(), crowd), /at most 4000 particles, got 4001/);
});

// One triangle of unit legs along +X and +Y: its +Y axis is the vertex (0, 1, 0).
function triangle() {
  return createMeshData({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceOffsets: new Uint32Array([0, 3]),
    cornerVertices: new Uint32Array([0, 1, 2]),
  });
}

test('particlesToMesh copies the instance at each live particle with its position and size', () => {
  const particles = launchesOf([{ origin: [1, 2, 3], size: 2 }, { origin: [-1, 0, 0], size: 0.5 }, { origin: [5, 5, 5], birth: 10 }]);
  const mesh = particlesToMesh(particles, triangle(), { time: 1 });
  assert.equal(mesh.vertexCount, 6);
  assert.equal(mesh.faceCount, 2);
  close([...mesh.positions], [1, 2, 3, 3, 2, 3, 1, 4, 3, -1, 0, 0, -0.5, 0, 0, -1, 0.5, 0]);
  assert.equal(validateTopology(editMesh(mesh)).faces, 2);
});

test('particlesToMesh turns each copy along its velocity, and the other way for the opposite velocity', () => {
  const along = particlesToMesh(launchesOf([{ origin: [0, 0, 0], velocity: [3, 0, 0] }]), triangle(), { time: 0, orient: 'velocity' });
  close(vertexOf(along, 2), [1, 0, 0]);
  const against = particlesToMesh(launchesOf([{ origin: [0, 0, 0], velocity: [-3, 0, 0] }]), triangle(), { time: 0, orient: 'velocity' });
  close(vertexOf(against, 2), [-1, 0, 0]);
});

test('particlesToMesh turns each copy by its spin about the spin axis', () => {
  const spinning = launchesOf([{ origin: [0, 0, 0], spinAxis: [0, 0, 1], spinRate: Math.PI / 2, spinStart: 0.3 }]);
  const mesh = particlesToMesh(spinning, triangle(), { time: 1, orient: 'spin' });
  close(vertexOf(mesh, 1), [0, 1, 0]);
  const plain = particlesToMesh(spinning, triangle(), { time: 1 });
  close(vertexOf(plain, 1), [1, 0, 0]);
});

test('particlesToMesh size option sets one size for every copy and the mesh is bounded before it is built', () => {
  const particles = launchesOf([{ origin: [0, 0, 0], size: 4 }]);
  close(vertexOf(particlesToMesh(particles, triangle(), { time: 0, size: 3 }), 1), [3, 0, 0]);
  assert.throws(() => particlesToMesh(launchesOf([{ origin: [0, 0, 0] }, { origin: [1, 0, 0] }]), triangle(), { maxVertices: 5 }), /particlesToMesh with 2 live particles of a 3 vertex mesh makes 6 vertices, over the limit of 5/);
  assert.throws(() => particlesToMesh(particles, triangle(), { time: 500 }), /found no live particle at time 500/);
  assert.throws(() => particlesToMesh(particles, triangle(), { orient: 'sideways' }), /orient must be one of none, velocity, spin, got "sideways"/);
  assert.throws(() => particlesToMesh(particles, triangle(), { size: -1 }), /size must be "particle" or a number above 0, got -1/);
});

test('particlesToInstances lists one column-major 4 x 4 matrix per live particle', () => {
  const particles = launchesOf([{ origin: [1, 2, 3], size: 2, life: 10 }, { origin: [0, 0, 0], birth: 5, life: 1 },{ origin: [4, 5, 6], velocity: [0, 1, 0], life: 1 }]);
  const list = particlesToInstances(particles, { time: 0.5 });
  assert.deepEqual(list.map(entry => entry.particle), [0, 2]);
  close(list[0].matrix, [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 1, 2, 3, 1]);
  close(list[1].matrix, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 5.5, 6, 1]);
  assert.deepEqual(particlesToInstances(particles, { time: 50 }), []);
});

test('particlesToInstances turns the matrix so the axis points along the velocity', () => {
  const [{ matrix }] = particlesToInstances(launchesOf([{ origin: [0, 0, 0], velocity: [2, 0, 0] }]), { time: 1, orient: 'velocity', size: 3 });
  close(matrix, [0, -3, 0, 0, 3, 0, 0, 0, 0, 0, 3, 0, 2, 0, 0, 1]);
  const [{ matrix: opposite }] = particlesToInstances(launchesOf([{ origin: [0, 0, 0], velocity: [-2, 0, 0] }]), { time: 1, orient: 'velocity', size: 3 });
  close(opposite, [0, 3, 0, 0, -3, 0, 0, 0, 0, 0, 3, 0, -2, 0, 0, 1]);
});

test('particlesToInstances is deterministic and leaves its input untouched', () => {
  const particles = launchesOf(TWO_PARTICLES);
  const before = snapshot(particles);
  const first = particlesToInstances(particles, { time: 0.3, orient: 'velocity' });
  const second = particlesToInstances(particles, { time: 0.3, orient: 'velocity' });
  assert.deepEqual(first, second);
  assert.equal(snapshot(particles), before);
});
