import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sphere } from '../src/geometry.js';
import { createFurSimulation, furGuideSkinNormals, growFur, poseFur, readFur, stepFur } from '../src/hair-fur.js';
import { createFurRibbons, furShareAtDistance, packFurChildren, packFurGuides } from '../src/hair-gpu.js';
import { buildStrandRibbons, smoothStrands } from '../src/hair-ribbons.js';
import { isLiveGeometry } from '../src/live-geometry.js';
import { loadFur } from '../src/mesh.js';

const RADIUS = 0.1;
const DATA_WIDTH = 2048;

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

function smallFur(options = {}) {
  const surface = ball();
  const fur = growFur(surface, { guides: 6, children: 5, points: 4, length: 0.03, curl: 0.05, frizz: 0.1, seed: 4, ...options });
  return { surface, fur, simulation: createFurSimulation(fur, surface, { stiffness: 0.2 }) };
}

// A WebGL2 context that records every call. Constants are their own names, objects are made on demand, and the state
// the fur pass saves comes back as `saved <NAME>` so a test can see it restored.
function recordingContext({ compiles = true, links = true } = {}) {
  const calls = [];
  const answers = {
    getParameter: name => `saved ${name}`,
    getShaderParameter: () => compiles,
    getProgramParameter: () => links,
    getShaderInfoLog: () => 'line 3: nonsense',
    getProgramInfoLog: () => 'varyings do not match',
    getUniformLocation: (program, name) => name,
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

function rendererHolding(geometry, part, context = recordingContext()) {
  const buffers = new Map([['positions', { buffer: 'positions' }], ['normals', { buffer: 'normals' }]]);
  return { context, geometryBuffers: new Map([[geometry, buffers]]), partLocations: new Map([[part, { batch: {} }]]), shadowsDirty: false, buffers };
}

const callsNamed = (context, name) => context.calls.filter(call => call[0] === name);

test('the child texture holds what the shader reads of every child, at the texel the shader looks in', () => {
  const { fur } = smallFur();
  const packed = packFurChildren(fur);
  assert.equal(packed.width, DATA_WIDTH);
  assert.equal(packed.texelsPerChild, 5 + fur.pointsPerStrand);
  assert.equal(packed.height, Math.ceil(fur.children.length * packed.texelsPerChild / DATA_WIDTH));
  assert.equal(packed.data.length, packed.width * packed.height * 4);
  fur.children.forEach((child, index) => {
    const texel = offset => Array.from(packed.data.subarray((index * packed.texelsPerChild + offset) * 4, (index * packed.texelsPerChild + offset) * 4 + 4));
    assert.deepEqual(texel(0), [...Array.from(fur.indices.subarray(child.face * 3, child.face * 3 + 3)), Math.fround(child.scale)]);
    assert.deepEqual(texel(1), [...child.barycentric.map(Math.fround), Math.fround(child.skin.radius)]);
    assert.deepEqual(texel(2), [...child.guides, child.guides.length]);
    assert.deepEqual(texel(3), [...Array.from(child.weights, Math.fround), 0]);
    assert.deepEqual(texel(4), [...child.skin.normal.map(Math.fround), 0]);
    for (let point = 0; point < fur.pointsPerStrand; point++) {
      assert.deepEqual(texel(5 + point), [...Array.from(child.offsets.subarray(point * 3, point * 3 + 3), Math.fround), 0]);
    }
  });
  assert.throws(() => packFurChildren({}), /packFurChildren needs the fur that growFur returned/);
});

test('flat skin packs a radius of 0, which the shader reads as a plane', () => {
  const flat = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 2, 1]) };
  const fur = growFur(flat, { guides: 2, children: 3, points: 3, length: 0.05, seed: 2 });
  const packed = packFurChildren(fur);
  assert.ok(fur.children.length > 0);
  fur.children.forEach((child, index) => {
    assert.equal(child.skin.radius, Infinity);
    assert.equal(packed.data[(index * packed.texelsPerChild + 1) * 4 + 3], 0);
    assert.equal(packed.data[(index * packed.texelsPerChild + 2) * 4 + 3], 2, 'two guides: the third slot stays empty');
    assert.equal(packed.data[(index * packed.texelsPerChild + 3) * 4 + 2], 0);
  });
});

test('the guide texture holds every guide point now and the skin normal under its root', () => {
  const { surface, fur, simulation } = smallFur();
  stepFur(simulation, 1 / 30, { positions: turned(surface.positions, 0.6), fields: [{ type: 'wind', direction: [1, 0, 0], strength: 8 }] });
  const row = (fur.pointsPerStrand + 1) * 4;
  const reused = new Float32Array(fur.guideCount * row);
  const data = packFurGuides(simulation, reused);
  assert.equal(data, reused);
  assert.deepEqual(packFurGuides(simulation), data);
  const normals = furGuideSkinNormals(simulation);
  for (let guide = 0; guide < fur.guideCount; guide++) {
    for (let point = 0; point < fur.pointsPerStrand; point++) {
      const expected = Array.from(simulation.state.positions.subarray((guide * fur.pointsPerStrand + point) * 3, (guide * fur.pointsPerStrand + point) * 3 + 3), Math.fround);
      assert.deepEqual(Array.from(data.subarray(guide * row + point * 4, guide * row + point * 4 + 3)), expected);
    }
    const normal = Array.from(data.subarray(guide * row + fur.pointsPerStrand * 4, guide * row + fur.pointsPerStrand * 4 + 3));
    assert.deepEqual(normal, Array.from(normals.subarray(guide * 3, guide * 3 + 3)));
    // On a ball the skin normal is the direction from the centre to the root, also after the ball turned.
    const root = Array.from(simulation.state.positions.subarray(guide * fur.pointsPerStrand * 3, guide * fur.pointsPerStrand * 3 + 3));
    const cosine = normal.reduce((sum, value, axis) => sum + value * root[axis] / Math.hypot(...root), 0);
    assert.ok(cosine > 0.999, `guide ${guide} normal is ${Math.acos(Math.min(1, cosine))} rad off its root`);
  }
  const into = new Float32Array(fur.guideCount * 3);
  assert.equal(furGuideSkinNormals(simulation, into), into);
});

test('a guide whose posed triangle has no area keeps the skin normal of the rest pose', () => {
  const { surface, simulation } = smallFur();
  const atRest = furGuideSkinNormals(simulation);
  poseFur(simulation, new Float32Array(surface.positions.length));
  assert.deepEqual(furGuideSkinNormals(simulation), atRest);
  assert.ok(atRest.every(Number.isFinite));
});

test('the geometry starts as the ribbons the CPU builds for the fur at rest', () => {
  const { fur, simulation } = smallFur();
  const look = { rootWidth: 0.002, tipWidth: 0.0005, subdivisions: 3, eye: [0.3, 0.2, 1] };
  const ribbons = createFurRibbons(simulation, look);
  const smooth = smoothStrands(readFur(simulation), fur.strandCount, fur.pointsPerStrand, 3);
  const expected = buildStrandRibbons(smooth.points, fur.strandCount, smooth.pointsPerStrand, look);
  assert.equal(ribbons.strandCount, fur.strandCount);
  for (const field of ['positions', 'normals', 'colors', 'indices']) assert.deepEqual(ribbons.geometry[field], expected[field], field);
  assert.equal(createFurRibbons(simulation).geometry.positions.length, fur.strandCount * ((fur.pointsPerStrand - 1) * 2 + 1) * 6);
  assert.throws(() => createFurRibbons({}), /createFurRibbons needs the simulation that createFurSimulation returned/);
  assert.throws(() => createFurRibbons(simulation, { eye: [0, 1] }), /Fur ribbons need eye/);
  assert.throws(() => createFurRibbons(simulation, { subdivisions: 9 }), /subdivisions must be a whole number from 1 to 8/);
});

test('an update uploads the guides and the surface, writes the ribbons into the buffers of the renderer and puts the state back', () => {
  const { surface, fur, simulation } = smallFur();
  const ribbons = createFurRibbons(simulation, { rootWidth: 0.002, tipWidth: 0.0005 });
  const part = { name: 'Fur', geometry: ribbons.geometry };
  const renderer = rendererHolding(ribbons.geometry, part);
  const { context } = renderer;
  stepFur(simulation, 1 / 30, { positions: turned(surface.positions, 0.3) });
  assert.equal(ribbons.update(renderer, part, { eye: [0, 0, 1] }), fur.strandCount);

  assert.deepEqual(callsNamed(context, 'transformFeedbackVaryings').map(call => call.slice(2)), [[['ribbonPosition', 'ribbonTangent'], 'SEPARATE_ATTRIBS']]);
  const vertexSource = callsNamed(context, 'shaderSource')[0][2];
  for (const name of ['childData', 'guideData', 'surfaceData', 'keptStrands', 'ribbonPosition', 'ribbonTangent']) assert.ok(vertexSource.includes(name), name);
  assert.deepEqual(callsNamed(context, 'bindBufferBase').map(call => call.slice(1)), [
    ['TRANSFORM_FEEDBACK_BUFFER', 0, renderer.buffers.get('positions')],
    ['TRANSFORM_FEEDBACK_BUFFER', 1, renderer.buffers.get('normals')],
    ['TRANSFORM_FEEDBACK_BUFFER', 0, null],
    ['TRANSFORM_FEEDBACK_BUFFER', 1, null],
  ]);
  const verticesPerStrand = ((fur.pointsPerStrand - 1) * 2 + 1) * 2;
  assert.deepEqual(callsNamed(context, 'drawArrays'), [['drawArrays', 'POINTS', 0, fur.strandCount * verticesPerStrand]]);
  const order = context.calls.map(call => call[0]);
  assert.ok(order.indexOf('beginTransformFeedback') < order.indexOf('drawArrays') && order.indexOf('drawArrays') < order.indexOf('endTransformFeedback'));
  assert.deepEqual(callsNamed(context, 'enable'), [['enable', 'RASTERIZER_DISCARD']]);
  assert.deepEqual(callsNamed(context, 'disable'), [['disable', 'RASTERIZER_DISCARD']]);

  // The child texture and the first surface texture are made whole; the guides go into theirs as a sub image.
  const made = callsNamed(context, 'texImage2D');
  assert.deepEqual(made.map(call => [call[3], call[4], call[5]]), [['RGBA32F', DATA_WIDTH, 1], ['RGBA32F', fur.pointsPerStrand + 1, fur.guideCount], ['RGBA32F', DATA_WIDTH, 1]]);
  assert.deepEqual(made[0][9], packFurChildren(fur).data);
  assert.deepEqual(Array.from(made[2][9].subarray(0, 8)), [...Array.from(simulation.surfacePositions.subarray(0, 3)), 0, ...Array.from(simulation.surfacePositions.subarray(3, 6)), 0]);
  const guideUploads = callsNamed(context, 'texSubImage2D');
  assert.equal(guideUploads.length, 1);
  assert.deepEqual(guideUploads[0].slice(1, 9), ['TEXTURE_2D', 0, 0, 0, fur.pointsPerStrand + 1, fur.guideCount, 'RGBA', 'FLOAT']);
  assert.deepEqual(guideUploads[0][9], packFurGuides(simulation));

  const uniforms = Object.fromEntries(context.calls.filter(call => call[0].startsWith('uniform')).map(call => [call[1], call.slice(2)]));
  assert.deepEqual(uniforms, {
    childData: [0], guideData: [1], surfaceData: [2], guideCount: [fur.guideCount], points: [fur.pointsPerStrand], subdivisions: [2],
    childTexels: [5 + fur.pointsPerStrand], keptStrands: [fur.strandCount], eye: [0, 0, 1], clump: [fur.settings.clump],
    clearance: [fur.settings.skinClearance], width: [0.002, 0.0005, 1, 0],
  });

  // What the pass changed is back as it was read: the renderer must find its own program, vertex array and textures.
  assert.deepEqual(callsNamed(context, 'useProgram').at(-1), ['useProgram', 'saved CURRENT_PROGRAM']);
  assert.deepEqual(callsNamed(context, 'bindVertexArray').at(-1), ['bindVertexArray', 'saved VERTEX_ARRAY_BINDING']);
  assert.deepEqual(callsNamed(context, 'bindBuffer').at(-1), ['bindBuffer', 'ARRAY_BUFFER', 'saved ARRAY_BUFFER_BINDING']);
  assert.deepEqual(callsNamed(context, 'activeTexture').at(-1), ['activeTexture', 'saved ACTIVE_TEXTURE']);
  assert.deepEqual(callsNamed(context, 'pixelStorei').at(-1), ['pixelStorei', 'UNPACK_FLIP_Y_WEBGL', 'saved UNPACK_FLIP_Y_WEBGL']);
  assert.deepEqual(callsNamed(context, 'bindTexture').slice(-3), [0, 1, 2].map(() => ['bindTexture', 'TEXTURE_2D', 'saved TEXTURE_BINDING_2D']));
  assert.deepEqual(callsNamed(context, 'bindTransformFeedback').at(-1), ['bindTransformFeedback', 'TRANSFORM_FEEDBACK', null]);

  // The renderer is told the fur moved: shadows are drawn again and culling gets a sphere that holds every guide.
  assert.equal(renderer.shadowsDirty, true);
  assert.equal(isLiveGeometry(ribbons.geometry), true);
  const { bounds } = renderer.partLocations.get(part).batch;
  for (let index = 0; index < simulation.guidePoints * 3; index += 3) {
    const distance = Math.hypot(...[0, 1, 2].map(axis => simulation.state.positions[index + axis] - bounds.center[axis]));
    assert.ok(distance <= bounds.radius - fur.settings.length[1] + 1e-9);
  }
});

test('a second update makes nothing again, and a clearance of null reaches the shader as off', () => {
  const { simulation } = smallFur({ skinClearance: null });
  const ribbons = createFurRibbons(simulation);
  const part = { geometry: ribbons.geometry };
  const renderer = rendererHolding(ribbons.geometry, part);
  ribbons.update(renderer, part, { eye: [0, 0, 1] });
  const after = renderer.context.calls.length;
  ribbons.update(renderer, part, { eye: [0, 1, 1] });
  const second = renderer.context.calls.slice(after);
  assert.equal(second.filter(call => call[0].startsWith('create') || call[0] === 'texImage2D' || call[0] === 'linkProgram').length, 0);
  assert.equal(second.filter(call => call[0] === 'texSubImage2D').length, 2, 'the guides and the surface');
  assert.deepEqual(second.find(call => call[0] === 'uniform1f' && call[1] === 'clearance'), ['uniform1f', 'clearance', -1]);
  assert.deepEqual(second.find(call => call[0] === 'uniform3f'), ['uniform3f', 'eye', 0, 1, 1]);
});

test('keep draws a share of the strands wider, and writes dropped strands once more so they collapse', () => {
  const { fur, simulation } = smallFur();
  const ribbons = createFurRibbons(simulation, { rootWidth: 0.002, tipWidth: 0.0005 });
  const part = { geometry: ribbons.geometry };
  const renderer = rendererHolding(ribbons.geometry, part);
  const { context } = renderer;
  const verticesPerStrand = ((fur.pointsPerStrand - 1) * 2 + 1) * 2;
  const kept = Math.round(fur.strandCount / 2);
  assert.equal(ribbons.update(renderer, part, { eye: [0, 0, 1], keep: 0.5 }), kept);
  assert.equal(ribbons.update(renderer, part, { eye: [0, 0, 1], keep: 0.5, leastWidthAngle: 0.001 }), kept);
  assert.equal(ribbons.update(renderer, part, { eye: [0, 0, 1], keep: 1, widen: 2 }), fur.strandCount);
  assert.equal(ribbons.update(renderer, part, { eye: [0, 0, 1], keep: 1e-4 }), 1);
  assert.deepEqual(callsNamed(context, 'drawArrays').map(call => call[3] / verticesPerStrand), [fur.strandCount, kept, fur.strandCount, fur.strandCount]);
  assert.deepEqual(callsNamed(context, 'uniform1i').filter(call => call[1] === 'keptStrands').map(call => call[2]), [kept, kept, fur.strandCount, 1]);
  assert.deepEqual(callsNamed(context, 'uniform4f').map(call => call.slice(2)), [
    [0.002, 0.0005, fur.strandCount / kept, 0],
    [0.002, 0.0005, fur.strandCount / kept, 0.001],
    [0.002, 0.0005, 2, 0],
    [0.002, 0.0005, fur.strandCount, 0],
  ]);
});

test('update says what to pass when the eye, the share or the renderer is wrong', () => {
  const { simulation } = smallFur();
  const ribbons = createFurRibbons(simulation);
  const part = { name: 'Fur', geometry: ribbons.geometry };
  const renderer = rendererHolding(ribbons.geometry, part);
  assert.throws(() => ribbons.update(renderer, part), /Fur ribbons need eye, the camera position/);
  assert.throws(() => ribbons.update(renderer, part, { eye: [0, 0, 1], keep: 0 }), /Fur keep \(share of the strands drawn, above 0 to 1\) must be a number from 0.0001 to 1; found 0/);
  assert.throws(() => ribbons.update(renderer, part, { eye: [0, 0, 1], widen: 0 }), /Fur widen/);
  assert.throws(() => ribbons.update(renderer, part, { eye: [0, 0, 1], leastWidthAngle: 1 }), /Fur leastWidthAngle \(radians\)/);
  assert.throws(() => ribbons.update({ context: recordingContext(), geometryBuffers: new Map() }, part, { eye: [0, 0, 1] }), /pass it to the renderer or replaceParts first \(Fur\)/);
  assert.throws(() => ribbons.update(undefined, {}, { eye: [0, 0, 1] }), /pass it to the renderer or replaceParts first\./);
  assert.throws(() => ribbons.update({ context: {}, geometryBuffers: renderer.geometryBuffers }, part, { eye: [0, 0, 1] }), /this renderer has no WebGL2 context; build them with readFur, smoothStrands and buildStrandRibbons/);
  ribbons.update(renderer, part, { eye: [0, 0, 1] });
  assert.throws(() => ribbons.update(rendererHolding(ribbons.geometry, part), part, { eye: [0, 0, 1] }), /belong to another renderer/);
});

test('a shader the driver refuses is reported with its log, and the state is still put back', () => {
  const { simulation } = smallFur();
  for (const [options, message] of [[{ compiles: false }, /fur ribbon shader did not compile: line 3: nonsense/], [{ links: false }, /fur ribbon program did not link: varyings do not match/]]) {
    const ribbons = createFurRibbons(simulation);
    const part = { geometry: ribbons.geometry };
    const renderer = rendererHolding(ribbons.geometry, part, recordingContext(options));
    assert.throws(() => ribbons.update(renderer, part, { eye: [0, 0, 1] }), message);
    assert.deepEqual(callsNamed(renderer.context, 'useProgram').at(-1), ['useProgram', 'saved CURRENT_PROGRAM']);
  }
});

test('dispose frees what an update made, and does nothing before the first update', () => {
  const { simulation } = smallFur();
  const ribbons = createFurRibbons(simulation);
  const part = { geometry: ribbons.geometry };
  const renderer = rendererHolding(ribbons.geometry, part);
  ribbons.dispose();
  assert.equal(renderer.context.calls.length, 0);
  ribbons.update(renderer, part, { eye: [0, 0, 1] });
  ribbons.dispose();
  ribbons.dispose();
  assert.equal(callsNamed(renderer.context, 'deleteProgram').length, 1);
  assert.equal(callsNamed(renderer.context, 'deleteTexture').length, 3);
  assert.equal(callsNamed(renderer.context, 'deleteVertexArray').length, 1);
  assert.equal(callsNamed(renderer.context, 'deleteTransformFeedback').length, 1);
});

test('the share of strands falls with the distance and stops at the least', () => {
  assert.equal(furShareAtDistance(0.5, 1), 1);
  assert.equal(furShareAtDistance(0, 1), 1);
  assert.equal(furShareAtDistance(4, 1), 0.25);
  assert.equal(furShareAtDistance(4, 1, { falloff: 1.5 }), 0.125);
  assert.equal(furShareAtDistance(4, 1, { falloff: 2 }), 0.1);
  assert.equal(furShareAtDistance(4, 1, { falloff: 2, least: 0.01 }), 0.0625);
  assert.equal(furShareAtDistance(100, 1, { least: 0.3 }), 0.3);
  assert.throws(() => furShareAtDistance(-1, 1), /distance of 0 or more and a fullDistance above 0/);
  assert.throws(() => furShareAtDistance(1, 0), /fullDistance above 0/);
  assert.throws(() => furShareAtDistance(1, 1, { falloff: 5 }), /Fur falloff/);
  assert.throws(() => furShareAtDistance(1, 1, { least: 0 }), /Fur least/);
});

test('loadFur brings the GPU ribbons with the rest of the fur', async () => {
  const fur = await loadFur();
  assert.equal(fur.createFurRibbons, createFurRibbons);
  assert.equal(fur.furShareAtDistance, furShareAtDistance);
  assert.equal(typeof fur.growFur, 'function');
});
