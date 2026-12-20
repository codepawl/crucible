import assert from 'node:assert/strict';
import { test } from 'node:test';
import { valueNoise } from '../src/force-field-math.js';
import { normalizeForceFields } from '../src/force-fields.js';
import { sphere } from '../src/geometry.js';
import { normalizeStrandOptions } from '../src/hair-dynamics.js';
import { SKIN_PASSES, createFurSimulation, growFur, poseFur, stepFur } from '../src/hair-fur.js';
import { createFurSolver, packFurColliders, packFurFields, packFurGuideRest } from '../src/hair-gpu-solver.js';
import { createFurRibbons, packFurGuides } from '../src/hair-gpu.js';
import { loadFur } from '../src/mesh.js';

const RADIUS = 0.1;
const DATA_WIDTH = 2048;
const VIEWPORT = [0, 0, 640, 480];
const COLOR_MASK = [true, true, true, false];

function ball() {
  const unitBall = sphere(24, 12);
  return { positions: Float32Array.from(unitBall.positions, value => value * RADIUS), normals: unitBall.normals, indices: unitBall.indices };
}

function turned(positions, angle) {
  const out = new Float32Array(positions.length);
  for (let index = 0; index < positions.length; index += 3) {
    out[index] = Math.cos(angle) * positions[index] + Math.sin(angle) * positions[index + 2];
    out[index + 1] = positions[index + 1];
    out[index + 2] = -Math.sin(angle) * positions[index] + Math.cos(angle) * positions[index + 2];
  }
  return out;
}

function smallFur(options = {}, dynamics = { stiffness: 0.2 }) {
  const surface = ball();
  const fur = growFur(surface, { guides: 6, children: 5, points: 4, length: 0.03, curl: 0.05, frizz: 0.1, seed: 4, ...options });
  return { surface, fur, simulation: createFurSimulation(fur, surface, dynamics) };
}

// A WebGL2 context that records every call. Constants are their own names, objects are made on demand, and the state
// the solver saves comes back as `saved <NAME>` so a test can see it restored. BLEND and DEPTH_TEST are on, the way a
// renderer leaves them; readPixels fills what it is given with the index of each number.
function recordingContext({ compiles = true, extension = {}, complete = true } = {}) {
  const calls = [];
  const answers = {
    getParameter: name => ({ VIEWPORT, COLOR_WRITEMASK: COLOR_MASK })[name] ?? `saved ${name}`,
    isEnabled: name => name === 'BLEND' || name === 'DEPTH_TEST',
    getExtension: () => extension,
    checkFramebufferStatus: () => (complete ? 'FRAMEBUFFER_COMPLETE' : 'FRAMEBUFFER_UNSUPPORTED'),
    getShaderParameter: () => compiles,
    getProgramParameter: () => true,
    getShaderInfoLog: () => 'line 9: nonsense',
    getUniformLocation: (program, name) => name,
    readPixels: (...values) => { values[6].forEach((_, index) => { values[6][index] = index; }); },
  };
  return new Proxy({}, {
    get(target, name) {
      if (name === 'calls') return calls;
      if (name === 'TEXTURE0') return 1000;
      if (/^[A-Z0-9_]+$/.test(name)) return name;
      return (...values) => {
        calls.push([name, ...values]);
        if (answers[name]) return answers[name](...values);
        return name.startsWith('create') ? { made: name, order: calls.length } : undefined;
      };
    },
  });
}

const callsNamed = (context, name) => context.calls.filter(call => call[0] === name);
const uniformsOf = context => Object.fromEntries(context.calls.filter(call => call[0].startsWith('uniform')).map(call => [call[1], call.slice(2)]));

// The hash and the blend of valueNoise as the solver shader does them: the three channels of one field from its packed
// seeds, at a point already scaled and drifted by the fraction of a cycle, on a lattice moved by the whole cycles.
function shaderNoise(seeds, at, drifted) {
  const cell = at.map(Math.floor);
  const fraction = at.map((value, axis) => (value - cell[axis]) ** 2 * (3 - 2 * (value - cell[axis])));
  const total = [0, 0, 0];
  for (let corner = 0; corner < 8; corner++) {
    const offset = [corner & 1, corner >> 1 & 1, corner >> 2 & 1];
    const lattice = Math.imul(cell[0] + offset[0] + drifted, 73856093) ^ Math.imul(cell[1] + offset[1] + drifted, 19349663) ^ Math.imul(cell[2] + offset[2] + drifted, 83492791);
    const weight = offset.reduce((product, bit, axis) => product * (bit ? fraction[axis] : 1 - fraction[axis]), 1);
    for (let channel = 0; channel < 3; channel++) {
      let hash = seeds[channel] ^ lattice;
      hash = Math.imul(hash ^ hash >>> 16, 0x7feb352d);
      hash = Math.imul(hash ^ hash >>> 15, 0x846ca68b);
      total[channel] += weight * (((hash ^ hash >>> 16) >>> 0) / 4294967296 * 2 - 1);
    }
  }
  return total;
}

test('the rest texture holds what the shader reads of every guide, at the texel the shader looks in', () => {
  const { fur, simulation } = smallFur();
  const rest = packFurGuideRest(simulation);
  assert.deepEqual([rest.width, rest.height, rest.data.length], [3 + fur.pointsPerStrand, fur.guideCount, (3 + fur.pointsPerStrand) * fur.guideCount * 4]);
  fur.guides.forEach((guide, index) => {
    const row = rest.data.subarray(index * rest.width * 4, (index + 1) * rest.width * 4);
    assert.deepEqual(Array.from(row.subarray(0, 3)), [0, 1, 2].map(corner => fur.indices[guide.face * 3 + corner]));
    assert.equal(row[3], Math.fround(guide.skin.radius));
    assert.deepEqual(Array.from(row.subarray(4, 7)), guide.barycentric.map(Math.fround));
    assert.deepEqual(Array.from(row.subarray(8, 11)), guide.skin.normal.map(Math.fround));
    for (let point = 0; point < fur.pointsPerStrand; point++) {
      const texel = row.subarray((3 + point) * 4, (4 + point) * 4);
      assert.deepEqual(Array.from(texel.subarray(0, 3)), Array.from(guide.local.subarray(point * 3, point * 3 + 3), Math.fround));
      assert.equal(texel[3], Math.fround(simulation.state.restLengths[index * fur.pointsPerStrand + point]));
    }
    // The first segment has no rest length and the others are the groomed segments.
    assert.equal(row[15], 0);
    assert.ok(row[19] > 0);
  });
  assert.throws(() => packFurGuideRest({}), /packFurGuideRest needs the simulation that createFurSimulation returned/);
});

test('flat skin packs a radius of 0 in the rest texture, which the shader reads as a plane', () => {
  const surface = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, -1]), normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) };
  const fur = growFur(surface, { guides: 3, children: 1, points: 3, length: 0.05, seed: 2 });
  const rest = packFurGuideRest(createFurSimulation(fur, surface));
  for (let guide = 0; guide < fur.guideCount; guide++) assert.equal(rest.data[guide * rest.width * 4 + 3], 0);
});

test('fields pack as the numbers the shader takes, and turbulence keeps its drift as whole cycles and a fraction', () => {
  const fields = normalizeForceFields([
    { type: 'wind', direction: [2, 0, 0], strength: 5, position: [1, 2, 3], falloff: 2, radius: 4 },
    { type: 'turbulence', strength: 7, scale: 30, rate: 4.5, seed: 9 },
    { type: 'vortex', axis: [0, 0, 3], strength: -2 },
    { type: 'drag', strength: 0.5 },
    { type: 'magnet', strength: 3, position: [0, 1, 0] },
  ]);
  const packed = packFurFields(fields, 3.7, 1 / 120);
  assert.equal(packed.count, 5);
  assert.deepEqual(Array.from(packed.kinds), [0, 1, 2, 3, 4, 0, 0, 0]);
  assert.deepEqual(Array.from(packed.vectors.subarray(0, 20)), [1, 0, 0, 5, 0, 0, 0, 7, 0, 0, 1, -2, 0, 0, 0, 0.5, 0, 0, 0, 3]);
  assert.deepEqual(Array.from(packed.places.subarray(0, 8)), [1, 2, 3, 2, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(packed.places.subarray(16, 20)), [0, 1, 0, 0]);
  assert.deepEqual(Array.from(packed.shapes.subarray(0, 4)), [4, 0, 0, 0]);
  assert.deepEqual(Array.from(packed.drifted), [0, 16, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(Array.from(packed.shapes.subarray(4, 8)), [0, 30, 3.7 * 4.5 - 16, 4.5 / 120].map(Math.fround));
  assert.equal(packed.seeds.length, 24);
});

test('the packed seeds and drift give the turbulence of the CPU fields, at every substep and on both sides of zero', () => {
  const [field] = normalizeForceFields([{ type: 'turbulence', strength: 1, scale: 7, rate: 4.5, seed: 5 }]);
  const time = 12.34;
  const stepSeconds = 1 / 120;
  const packed = packFurFields([field], time, stepSeconds);
  const seeds = Array.from(packed.seeds.subarray(0, 3));
  const fraction = time * field.rate - packed.drifted[0];
  for (const point of [[0.11, 0.02, -0.07], [-0.4, -0.31, 0.5], [0, 0, 0], [-1.6, 2.2, -0.001]]) {
    for (let done = 1; done <= 4; done++) {
      const drift = fraction + done * field.rate * stepSeconds;
      const fromShader = shaderNoise(seeds, point.map(value => value * field.scale + drift), packed.drifted[0]);
      const cycles = (time + done * stepSeconds) * field.rate;
      const expected = [0, 1, 2].map(channel => valueNoise(field.seed, point[0] * field.scale + cycles, point[1] * field.scale + cycles, point[2] * field.scale + cycles, channel));
      for (let channel = 0; channel < 3; channel++) assert.ok(Math.abs(fromShader[channel] - expected[channel]) < 1e-9, `${point} substep ${done} channel ${channel}`);
    }
  }
});

test('a field or a collider only the CPU solver runs is refused with the way out', () => {
  const shaped = normalizeForceFields([{ type: 'wind' }, { type: 'harmonic', strength: 1 }]);
  assert.throws(() => packFurFields(shaped, 0, 1 / 120), /Fur force field 2 is a harmonic field, which the GPU solver does not run \(it runs wind, turbulence, vortex, drag, magnet\); step this fur with stepFur instead/);
  assert.throws(() => packFurColliders([{ kind: 'ball', center: [0, 0, 0], radius: 1 }, { kind: 'mesh', grid: {} }]), /Fur collider 2 is a mesh, which the GPU solver does not run \(it runs balls and capsules\); step this fur with stepFur instead/);
});

test('balls and capsules pack as an axis and a radius, a ball ending where it starts', () => {
  const { colliders } = normalizeStrandOptions({ colliders: [{ kind: 'sphere', center: [1, 2, 3], radius: 0.5 }, { kind: 'capsule', start: [0, 0, 0], end: [0, 4, 0], radius: 0.25 }] });
  const packed = packFurColliders(colliders);
  assert.equal(packed.count, 2);
  assert.deepEqual(Array.from(packed.starts.subarray(0, 8)), [1, 2, 3, 0.5, 0, 0, 0, 0.25]);
  assert.deepEqual(Array.from(packed.ends.subarray(0, 6)), [1, 2, 3, 0, 4, 0]);
  assert.equal(packed.starts.length, 16 * 4);
});

test('a step seeds the guides from the simulation, draws the next ones in one pass and puts the state back', () => {
  const { surface, fur, simulation } = smallFur({}, { stiffness: 0.2, damping: 3, friction: 0.3, substeps: 4, iterations: 6, strandRadius: 0.001, gravity: [0, -9.81, 0] });
  stepFur(simulation, 1 / 30);
  const seededGuides = packFurGuides(simulation);
  const solver = createFurSolver(simulation);
  const context = recordingContext();
  const renderer = { context };
  const posed = turned(surface.positions, 0.3);
  const fields = [{ type: 'wind', direction: [1, 0, 0], strength: 4 }, { type: 'turbulence', strength: 2, scale: 30, rate: 2.5, seed: 3 }];
  const colliders = [{ kind: 'ball', center: [0, 0.2, 0], radius: 0.05 }];
  const timeBefore = simulation.state.time;
  assert.equal(solver.step(renderer, 1 / 30, { positions: posed, fields, colliders }), simulation);

  // The rest texture, the two targets (the first holds the guides and speeds the simulation had) and the surface.
  const made = callsNamed(context, 'texImage2D');
  const width = fur.pointsPerStrand + 1;
  assert.deepEqual(made.map(call => [call[3], call[4], call[5]]), [['RGBA32F', 3 + fur.pointsPerStrand, fur.guideCount], ['RGBA32F', width, fur.guideCount], ['RGBA32F', width, fur.guideCount], ['RGBA32F', width, fur.guideCount], ['RGBA32F', width, fur.guideCount], ['RGBA32F', DATA_WIDTH, 1]]);
  assert.deepEqual(made[0][9], packFurGuideRest(simulation).data);
  assert.deepEqual(made[1][9], seededGuides);
  const speeds = made[2][9];
  for (let guide = 0; guide < fur.guideCount; guide++) {
    for (let point = 0; point < fur.pointsPerStrand; point++) {
      for (let axis = 0; axis < 3; axis++) assert.equal(speeds[(guide * width + point) * 4 + axis], Math.fround(simulation.state.velocities[(guide * fur.pointsPerStrand + point) * 3 + axis]));
    }
  }
  assert.ok(speeds.some(value => value !== 0));
  assert.deepEqual([made[3][9], made[4][9]], [null, null]);
  // The surface the simulation stood on is uploaded first, then the pose of this step goes into the same texture.
  const moved = callsNamed(context, 'texSubImage2D');
  assert.equal(moved.length, 1);
  assert.deepEqual(Array.from(moved[0][9].subarray(0, 4)), [...Array.from(posed.subarray(0, 3)), 0]);
  assert.equal(simulation.surfacePositions, posed);

  assert.deepEqual(callsNamed(context, 'getExtension'), [['getExtension', 'EXT_color_buffer_float']]);
  assert.deepEqual(callsNamed(context, 'drawBuffers').map(call => call[1]), [['COLOR_ATTACHMENT0', 'COLOR_ATTACHMENT1'], ['COLOR_ATTACHMENT0', 'COLOR_ATTACHMENT1']]);
  const fragmentSource = callsNamed(context, 'shaderSource')[1][2];
  assert.ok(fragmentSource.includes(`#define POINTS ${fur.pointsPerStrand}`));
  for (const name of ['positionData', 'velocityData', 'restData', 'surfaceData', 'valueNoise', 'projectLengths', 'collide', 'keepOffSkin']) assert.ok(fragmentSource.includes(name), name);
  assert.equal(SKIN_PASSES, 12);
  assert.ok(fragmentSource.includes(`for (int pass = 0; pass < ${SKIN_PASSES}; pass++)`), 'the shader lifts the fur off the skin for as many rounds as stepFur');

  // One triangle over a texture of a row a guide, drawn into the second target while the first is read.
  assert.deepEqual(callsNamed(context, 'drawArrays'), [['drawArrays', 'TRIANGLES', 0, 3]]);
  assert.deepEqual(callsNamed(context, 'viewport')[0], ['viewport', 0, 0, width, fur.guideCount]);
  const framebuffers = callsNamed(context, 'createFramebuffer').map((_, index) => callsNamed(context, 'bindFramebuffer')[index][2]);
  const drawnInto = callsNamed(context, 'bindFramebuffer').filter(call => call[1] === 'FRAMEBUFFER').at(-1)[2];
  assert.equal(drawnInto, framebuffers[1]);

  const uniforms = uniformsOf(context);
  const stepSeconds = 1 / 120;
  assert.deepEqual(uniforms.positionData, [0]);
  assert.deepEqual(uniforms.velocityData, [1]);
  assert.deepEqual(uniforms.restData, [2]);
  assert.deepEqual(uniforms.surfaceData, [3]);
  assert.deepEqual([uniforms.pointCount, uniforms.substeps, uniforms.iterations, uniforms.fieldCount, uniforms.colliderCount], [[fur.pointsPerStrand], [4], [6], [2], [1]]);
  assert.deepEqual(uniforms.motion, [stepSeconds, 1 - 3 * stepSeconds, 1 - Math.pow(0.8, stepSeconds * 120), 0.3]);
  assert.deepEqual(uniforms.gravity, [0, -9.81, 0, 0.001]);
  assert.deepEqual(uniforms.clearance, [fur.settings.skinClearance]);
  const packedFields = packFurFields(simulation.state.options.fields, timeBefore, stepSeconds);
  assert.deepEqual(uniforms.fieldKind, [packedFields.kinds]);
  assert.deepEqual(uniforms.fieldVector, [packedFields.vectors]);
  assert.deepEqual(uniforms.fieldShape, [packedFields.shapes]);
  assert.deepEqual(uniforms.fieldSeed, [packedFields.seeds]);
  assert.deepEqual(uniforms.fieldDriftWhole, [packedFields.drifted]);
  assert.deepEqual(Array.from(uniforms.colliderStart[0].subarray(0, 4)), [0, 0.2, 0, 0.05].map(Math.fround));
  assert.ok(Math.abs(simulation.state.time - (timeBefore + 1 / 30)) < 1e-12);

  // The tests that would drop pixels are off for the pass and on again after, and the renderer finds its own
  // framebuffers, viewport, colour mask, pixel buffers, program, vertex array and textures.
  assert.deepEqual(callsNamed(context, 'disable'), [['disable', 'BLEND'], ['disable', 'DEPTH_TEST']]);
  assert.deepEqual(callsNamed(context, 'enable'), [['enable', 'BLEND'], ['enable', 'DEPTH_TEST']]);
  assert.deepEqual(callsNamed(context, 'colorMask'), [['colorMask', true, true, true, true], ['colorMask', ...COLOR_MASK]]);
  assert.deepEqual(callsNamed(context, 'viewport').at(-1), ['viewport', ...VIEWPORT]);
  assert.deepEqual(callsNamed(context, 'bindFramebuffer').slice(-2), [['bindFramebuffer', 'READ_FRAMEBUFFER', 'saved READ_FRAMEBUFFER_BINDING'], ['bindFramebuffer', 'DRAW_FRAMEBUFFER', 'saved DRAW_FRAMEBUFFER_BINDING']]);
  assert.deepEqual(callsNamed(context, 'bindBuffer').slice(-3), [['bindBuffer', 'PIXEL_UNPACK_BUFFER', 'saved PIXEL_UNPACK_BUFFER_BINDING'], ['bindBuffer', 'PIXEL_PACK_BUFFER', 'saved PIXEL_PACK_BUFFER_BINDING'], ['bindBuffer', 'ARRAY_BUFFER', 'saved ARRAY_BUFFER_BINDING']]);
  assert.deepEqual(callsNamed(context, 'useProgram').at(-1), ['useProgram', 'saved CURRENT_PROGRAM']);
  assert.deepEqual(callsNamed(context, 'bindVertexArray').at(-1), ['bindVertexArray', 'saved VERTEX_ARRAY_BINDING']);
  assert.deepEqual(callsNamed(context, 'bindTexture').slice(-4), [0, 1, 2, 3].map(() => ['bindTexture', 'TEXTURE_2D', 'saved TEXTURE_BINDING_2D']));
  assert.deepEqual(callsNamed(context, 'activeTexture').at(-1), ['activeTexture', 'saved ACTIVE_TEXTURE']);

  // The next step makes nothing again, keeps the fields and colliders it was given and draws back into the first target.
  const callsBefore = context.calls.length;
  solver.step(renderer, 1 / 30);
  const later = context.calls.slice(callsBefore);
  assert.equal(later.filter(call => call[0].startsWith('create') || call[0] === 'texImage2D' || call[0] === 'texSubImage2D').length, 0);
  assert.equal(later.filter(call => call[0] === 'bindFramebuffer' && call[1] === 'FRAMEBUFFER')[0][2], framebuffers[0]);
  assert.deepEqual(later.filter(call => call[0] === 'uniform1i' && call[1] === 'colliderCount')[0], ['uniform1i', 'colliderCount', 1]);
});

test('stiffness 1 pulls all the way and a clearance of null reaches the shader as off', () => {
  const { simulation } = smallFur({ skinClearance: null }, { stiffness: 1, damping: 500 });
  const context = recordingContext();
  createFurSolver(simulation).step({ context }, 1 / 30);
  const uniforms = uniformsOf(context);
  assert.deepEqual(uniforms.motion.slice(1, 3), [0, 1]);
  assert.deepEqual(uniforms.clearance, [-1]);
  assert.equal(callsNamed(context, 'texSubImage2D').length, 0);
});

test('read copies the guides and their speeds back and carries the groomed shape onto the pose', () => {
  const { surface, fur, simulation } = smallFur();
  const twin = smallFur().simulation;
  const solver = createFurSolver(simulation);
  const context = recordingContext();
  const renderer = { context };
  assert.equal(solver.read(renderer), simulation);
  assert.equal(context.calls.length, 0);

  const posed = turned(surface.positions, 0.3);
  const restBefore = Float64Array.from(simulation.state.rest);
  solver.step(renderer, 1 / 30, { positions: posed });
  // The step leaves the CPU copy of the groomed shape alone: the shader carries its own.
  assert.deepEqual(simulation.state.rest, restBefore);
  assert.equal(solver.read(renderer), simulation);
  const reads = callsNamed(context, 'readPixels');
  assert.deepEqual(reads.map(call => call.slice(1, 7)), [[0, 0, fur.pointsPerStrand, fur.guideCount, 'RGBA', 'FLOAT'], [0, 0, fur.pointsPerStrand, fur.guideCount, 'RGBA', 'FLOAT']]);
  assert.deepEqual(callsNamed(context, 'readBuffer').map(call => call[1]), ['COLOR_ATTACHMENT1', 'COLOR_ATTACHMENT0']);
  // The recording context answers each number with its index: x, y and z of every texel land in the state.
  for (const name of ['positions', 'velocities']) {
    for (let index = 0; index < fur.guideCount * fur.pointsPerStrand; index++) {
      assert.deepEqual(Array.from(simulation.state[name].subarray(index * 3, index * 3 + 3)), [index * 4, index * 4 + 1, index * 4 + 2]);
    }
  }
  poseFur(twin, posed);
  assert.deepEqual(simulation.state.rest, twin.state.rest);
  assert.notDeepEqual(simulation.state.rest, restBefore);
  assert.deepEqual(callsNamed(context, 'bindFramebuffer').slice(-2), [['bindFramebuffer', 'READ_FRAMEBUFFER', 'saved READ_FRAMEBUFFER_BINDING'], ['bindFramebuffer', 'DRAW_FRAMEBUFFER', 'saved DRAW_FRAMEBUFFER_BINDING']]);
});

test('ribbons given the solver read its guides and surface where they are and upload nothing', () => {
  const { surface, fur, simulation } = smallFur();
  const ribbons = createFurRibbons(simulation);
  const solver = createFurSolver(simulation);
  const part = { name: 'Fur', geometry: ribbons.geometry };
  const context = recordingContext();
  const buffers = new Map([['positions', { buffer: 'positions' }], ['normals', { buffer: 'normals' }]]);
  const renderer = { context, geometryBuffers: new Map([[ribbons.geometry, buffers]]), partLocations: new Map([[part, { batch: {} }]]), shadowsDirty: false };

  // Before any step the solver is seeded where the simulation stands, so a still can be drawn first.
  assert.equal(ribbons.update(renderer, part, { eye: [0, 0, 1], solver }), fur.strandCount);
  const guideTextures = callsNamed(context, 'texImage2D').filter(call => call[4] === fur.pointsPerStrand + 1);
  assert.deepEqual(guideTextures[0][9], packFurGuides(simulation));
  assert.equal(callsNamed(context, 'texSubImage2D').length, 0);

  const posed = turned(surface.positions, 0.3);
  solver.step(renderer, 1 / 30, { positions: posed });
  const callsBefore = context.calls.length;
  ribbons.update(renderer, part, { eye: [0, 0, 1], solver });
  const later = context.calls.slice(callsBefore);
  assert.equal(later.filter(call => call[0] === 'texImage2D' || call[0] === 'texSubImage2D').length, 0);
  assert.equal(later.filter(call => call[0] === 'drawArrays').length, 1);
  const { guides, surface: surfaceTexture } = solver.textures(renderer);
  const bound = later.filter(call => call[0] === 'bindTexture').map(call => call[2]);
  assert.ok(bound.includes(guides) && bound.includes(surfaceTexture));

  // The bound comes from the posed surface: every vertex is inside it with room for a guide and a child on top.
  const { bounds } = renderer.partLocations.get(part).batch;
  for (let index = 0; index < posed.length; index += 3) {
    const distance = Math.hypot(...[0, 1, 2].map(axis => posed[index + axis] - bounds.center[axis]));
    assert.ok(distance <= bounds.radius - 2 * fur.settings.length[1] + 1e-6);
  }
  assert.throws(() => ribbons.update(renderer, part, { eye: [0, 0, 1], solver: createFurSolver(smallFur().simulation) }), /Fur ribbons take as solver the createFurSolver made for the same simulation/);
  assert.throws(() => ribbons.update(renderer, part, { eye: [0, 0, 1], solver: {} }), /made for the same simulation/);
});

test('the solver says what to do when the renderer, the GPU or an input cannot run it', () => {
  const { surface, simulation } = smallFur();
  assert.throws(() => createFurSolver({}), /createFurSolver needs the simulation that createFurSimulation returned/);
  const solver = createFurSolver(simulation);
  assert.throws(() => solver.step({ context: {} }, 1 / 30), /this renderer has no WebGL2 context; step the fur with stepFur instead/);
  assert.throws(() => solver.step(undefined, 1 / 30), /no WebGL2 context/);
  assert.throws(() => solver.step({ context: recordingContext({ extension: null }) }, 1 / 30), /need EXT_color_buffer_float, and this browser or GPU does not offer it; step the fur with stepFur instead/);
  assert.throws(() => solver.step({ context: recordingContext({ complete: false }) }, 1 / 30), /could not draw into its float textures on this GPU; step the fur with stepFur instead/);
  const refused = recordingContext({ compiles: false });
  assert.throws(() => solver.step({ context: refused }, 1 / 30), /fur solver shader did not compile: line 9: nonsense/);
  assert.deepEqual(callsNamed(refused, 'useProgram').at(-1), ['useProgram', 'saved CURRENT_PROGRAM']);

  const renderer = { context: recordingContext() };
  assert.throws(() => solver.step(renderer, 0.5), /Fur step dt \(seconds\) must be a number from 0.000001 to 0.1; found 0.5/);
  assert.throws(() => solver.step(renderer, 1 / 30, { fields: [{ type: 'gale' }] }), /Fur force fields 1 type must be one of/);
  assert.throws(() => solver.step(renderer, 1 / 30, { colliders: [{ kind: 'cube' }] }), /Strand collider 1 kind must be one of ball/);
  assert.throws(() => solver.step(renderer, 1 / 30, { fields: [{ type: 'harmonic', strength: 1 }] }), /step this fur with stepFur instead/);
  assert.equal(renderer.context.calls.length, 0);
  solver.step(renderer, 1 / 30, { fields: [] });
  assert.throws(() => solver.step(renderer, 1 / 30, { positions: surface.positions.subarray(3) }), /Posed surface positions must hold the same/);
  assert.deepEqual(callsNamed(renderer.context, 'useProgram').at(-1), ['useProgram', 'saved CURRENT_PROGRAM']);
  assert.throws(() => solver.step({ context: recordingContext() }, 1 / 30), /This fur solver belongs to another renderer; make one createFurSolver for each renderer/);
});

test('dispose frees what a step made, and does nothing before the first step', () => {
  const { simulation } = smallFur();
  const solver = createFurSolver(simulation);
  const context = recordingContext();
  solver.dispose();
  assert.equal(context.calls.length, 0);
  solver.step({ context }, 1 / 30);
  solver.dispose();
  solver.dispose();
  assert.equal(callsNamed(context, 'deleteProgram').length, 1);
  assert.equal(callsNamed(context, 'deleteFramebuffer').length, 2);
  assert.equal(callsNamed(context, 'deleteTexture').length, 6);
  assert.equal(callsNamed(context, 'deleteVertexArray').length, 1);
});

test('loadFur brings the GPU solver with the rest of the fur', async () => {
  const fur = await loadFur();
  assert.equal(fur.createFurSolver, createFurSolver);
  assert.equal(typeof fur.poseFur, 'function');
});

test('the fur solver shares the WebGL2 handle and keeps its textures on that context', () => {
  const { simulation } = smallFur();
  const solver = createFurSolver(simulation);
  const glContext = recordingContext();
  const handle = { backend: 'webgl2', glContext, gpuDevice: null };
  assert.equal(solver.step(handle, 1 / 30), simulation);
  assert.equal(solver.textures(handle).guides, solver.textures({ context: glContext }).guides);
  assert.throws(() => solver.step({ ...handle, backend: 'webgpu' }, 1 / 30), /no WebGL2 context/);
  solver.dispose();
});
