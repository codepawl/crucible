import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { createAgentScene } from '../src/agent-scene.js';
import { coplanarMode } from '../src/coplanar-overlap.js';
import { carryFrameFlush, frameFlushes } from '../src/depth-layer.js';
import { sheetOrder } from '../src/flush-sheet-order.js';
import { glassBoundary } from '../src/flush-glass-boundaries.js';
import { box, sphere } from '../src/geometry.js';
import { solidLayerBound } from '../src/primitive-depth.js';
import { contactRanks } from '../src/flush-static.js';
import { markLiveGeometry } from '../src/live-geometry.js';
import { peelLayers } from '../src/flush-peel.js';
import { RenderTargetLedger } from '../src/render-target-ledger.js';
import { layerBudget } from '../src/flush-budget.js';
import { cachedGlassTree, glassTree } from '../src/flush-glass-tree.js';
import { crowdTransform } from '../src/flush-crowd-transform.js';
import { blockCapacity, depthBlock } from '../src/glaze-webgpu-depth-block.js';
import { setCrowdFlushSampler } from '../src/flush-frame.js';
import { orderedRuns } from '../src/flush-mode.js';
import { findFlushPairsSteps } from '../src/flush-search.js';
import { drainSteps } from '../src/flush-search-runner.js';
import { rankIslands, wideRanks } from '../src/flush-islands.js';
import { layerPlan } from '../src/glaze-webgpu-layer-plan.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';

test('camera moves reuse contact ranks until a part or its geometry changes', () => {
  const parts = [tile('wall', 0, 2), tile('film', 0, 1)];
  const views = () => parts.map(source => ({ ...source, source }));
  for (const accurate of [false, true]) {
    const ranks = contactRanks(accurate);
    const first = ranks(views(), []);
    assert.equal(first.size, 1);
    assert.equal(ranks(views(), []), first);
    parts[1].matrix[12] = 10;
    const moved = ranks(views(), []);
    assert.equal(moved.size, 0);
    parts[1].matrix[12] = 0;
    const back = ranks(views(), []);
    assert.equal(back.size, 1);
    parts[1].material.doubleSided = !parts[1].material.doubleSided;
    const sided = ranks(views(), []);
    assert.notEqual(sided, back);
    parts[1].depthLayer = (parts[1].depthLayer ?? 0) + 1;
    const layered = ranks(views(), []);
    assert.notEqual(layered, sided);
    parts[1].geometry.indices = parts[1].geometry.indices.slice();
    assert.notEqual(ranks(views(), []), layered);
    const posed = views();
    posed[0].geometry = { ...posed[0].geometry };
    assert.notEqual(ranks(posed, []), ranks(posed, []));
    const notes = [];
    parts[1].matrix[0] = 0;
    ranks(views(), notes);
    assert.equal(notes[0].reason, 'collapsed-node');
    notes[0].reason = 'edited';
    const repeated = [];
    ranks(views(), repeated);
    assert.equal(repeated[0].reason, 'collapsed-node');
    parts[1].matrix[0] = 1;
    delete parts[1].depthLayer;
  }
});

test('only rigid, unchanged convex primitives can bound transparent layers by facing', () => {
  const part = { geometry: sphere(12, 8), material: {} };
  const batch = { parts: [part], instanceCount: 1 };
  const bound = () => solidLayerBound([batch], 192);
  assert.equal(bound(), 1);
  batch.cullMode = 'none';
  assert.equal(bound(), 2);
  batch.parts.push({ geometry: box(0), material: {} });
  assert.equal(bound(), 192);
  batch.instanceCount++;
  assert.equal(bound(), 4);
  part.geometry.positions[3] += 1;
  assert.equal(bound(), 192);
  part.geometry = box(0);
  part.geometry.indices[0]++;
  assert.equal(bound(), 192);
  part.geometry = { ...sphere(8, 6) };
  assert.equal(bound(), 192);
  part.geometry = box(0.1);
  assert.equal(bound(), 192);
  part.geometry = box(0, 3, true);
  assert.equal(bound(), 4);
  batch.deformed = true;
  assert.equal(bound(), 192);
  batch.deformed = false;
  part.material.tag = 'wind';
  assert.equal(bound(), 192);
  part.material.tag = 'surface';
  assert.equal(bound(), 4);
  markLiveGeometry(part.geometry);
  assert.equal(bound(), 192);
});

test('volume headers preserve affine transforms, shell addresses, budgets and tint updates', () => {
  const cached = cachedGlassTree(true);
  const matrix = mat4.create();
  matrix[0] = 2;
  matrix[4] = 0.5;
  const material = { transmission: 1, thickness: 2, ior: 1.4, attenuationColor: [1, 0.5, 1], attenuationDistance: 2 };
  const source = { matrix, geometry: sphere(8, 4), material };
  const shell = { ...source, source };
  const data = cached([shell], assert.fail);
  const start = data[11] * 4;
  assert.ok(start > 0);
  assert.deepEqual([...data.slice(start, start + 4)], [1, 1, 1, 64]);
  assert.equal(data[start + 7], 1);
  assert.equal(data[start + 8], 0.5);
  assert.equal(data[start + 12], -0.25);
  assert.equal(data[start + 21], Math.fround(Math.log(0.5) / 2));
  material.attenuationColor[1] = 0.25;
  assert.equal(cached([shell], assert.fail)[start + 21], Math.fround(Math.log(0.25) / 2));
  assert.equal(cached([shell], assert.fail, null, false)[11], 0);
  const wall = { geometry: box(0), matrix: mat4.create(), material: {} };
  const blocked = cached([shell, { ...wall, source: wall }], assert.fail);
  assert.equal(blocked[blocked[11] * 4 + 1], 1);
  wall.matrix[14] = -5;
  const clear = cached([shell, { ...wall, source: wall }], assert.fail);
  assert.equal(clear[clear[11] * 4 + 1], clear[10]);
  assert.ok(clear[10] > 1);
  const shells = Array(9).fill(shell);
  const realtime = glassTree(shells, false, assert.fail);
  assert.equal(realtime[realtime[11] * 4], 9);
  assert.equal(realtime.volumeInfo.batches, 2);
  const nested = cached(shells, assert.fail);
  assert.equal(nested[nested[11] * 4], 9);
  const deep = cached(Array(100).fill(shell), assert.fail);
  assert.equal(deep.volumeInfo.bodies, 100);
  assert.ok(deep.volumeInfo.batches * deep[deep[11] * 4 + 3] > 200);
  assert.equal(cached([shell], assert.fail, new Float32Array([0, 1, 0, 0]))[11], 0);
  matrix[0] = 0;
  assert.equal(cached([shell], assert.fail)[11], 0);
});

test('only separated round spheres can skip the interior traversal', () => {
  const geometry = sphere(12, 8);
  const material = { transmission: 1, thickness: 1 };
  const parts = [0, 2, 5].map(x => {
    const matrix = mat4.create();
    matrix[12] = x;
    return { matrix, geometry, source: { matrix, geometry, material } };
  });
  const tree = glassTree(parts, true, assert.fail);
  const start = tree[11] * 4;
  assert.deepEqual(parts.map((_, i) => tree[start + 15 + 24 * i]), [0, 0, 1]);
});

test('a thousand mesh instances share a single local tree with stable material precedence', () => {
  const geometry = box(0);
  const cached = cachedGlassTree(false);
  const parts = Array.from({ length: 1000 }, (_, index) => {
    const source = { name: 'box' + index, matrix: mat4.create(), geometry, material: { transmission: 1, thickness: 1 } };
    source.matrix[12] = index;
    return { ...source, source };
  });
  const tree = cached(parts, assert.fail);
  const start = tree[11] * 4;
  assert.equal(tree.volumeInfo.bodies, 1000);
  assert.equal(tree.volumeInfo.meshes, 1);
  assert.equal(tree[start + 15], tree[start + 15 + 24 * 999]);
  assert.ok(tree.byteLength < 200000);
  parts[0].material.dielectricPriority = 5;
  assert.equal(cached(parts, assert.fail)[start + 11], 1000);
  assert.equal(cached(parts.reverse(), assert.fail)[start + 11 + 24 * 999], 1000);
  parts[0].material.dielectricPriority = Infinity;
  assert.throws(() => cached(parts, assert.fail), /dielectricPriority/);
});

test('glass proxies close simple holes, thicken sheets and remove duplicate triangles without mutating input', () => {
  const mesh = box(0);
  const original = mesh.indices.slice();
  const open = { ...mesh, indices: mesh.indices.slice(6) };
  assert.equal(glassBoundary(open, { glassBoundary: 'solid' }), null);
  const repaired = glassBoundary(open, {});
  assert.equal(repaired.kind, 'repair');
  assert.equal(repaired.geometry.indices.length, original.length);
  assert.equal(glassBoundary(repaired.geometry, {}).kind, 'solid');
  const sheet = { ...mesh, indices: mesh.indices.slice(0, 6) };
  assert.equal(glassBoundary(sheet, {}).kind, 'thin');
  const thick = glassBoundary(sheet, { glassBoundary: 'solidify', thickness: 0.2 });
  assert.equal(thick.kind, 'solidify');
  assert.equal(glassBoundary(thick.geometry, {}).kind, 'solid');
  const duplicated = { ...mesh, indices: new Uint32Array([...original, ...original.slice().reverse()]) };
  assert.deepEqual(glassBoundary(duplicated, {}).geometry.indices, new Uint32Array(original));
  assert.deepEqual(mesh.indices, original);
  assert.throws(() => glassBoundary(mesh, { glassBoundary: 'unknown' }), /glassBoundary/);
});

test('posed mesh refits enclose every leaf and update normals across a welded UV seam', () => {
  const cached = cachedGlassTree(false);
  const geometry = sphere(8, 4);
  const source = { geometry, matrix: mat4.create(), material: { transmission: 1, thickness: 1 }, morph: {} };
  const posed = positions => cached([{ source, matrix: source.matrix, geometry: { ...geometry, positions } }], assert.fail);
  const tree = posed(geometry.positions);
  const header = tree[11] * 4;
  assert.ok(header > 0);
  assert.deepEqual([...tree.slice(header, header + 4)], [1, 1, tree[0] + 1, 24]);
  assert.equal(tree[header + 7], 0);
  const positions = geometry.positions.slice();
  for (let i = 0; i < positions.length; i += 3) positions[i] += positions[i + 1] * 2;
  const moved = posed(positions);
  assert.notEqual(tree, moved);
  const normals = header + moved[header + 27] * 4;
  assert.notDeepEqual(moved.slice(normals, normals + 12), tree.slice(normals, normals + 12));
  for (let index = 1; index <= moved[0]; index++) {
    const node = index * 16;
    assert.equal(moved[node + 15], tree[node + 15]);
    for (let child = index + 1; child < moved[node + 15]; child++) {
      if (moved[child * 16 + 15] > 0) continue;
      for (const corner of [0, 4, 8]) {
        for (let axis = 0; axis < 3; axis++) {
          const point = moved[child * 16 + corner + axis];
          assert.ok(moved[node + axis] <= point && point <= moved[node + 4 + axis]);
        }
      }
    }
  }
  positions[3] += 0.00001;
  assert.equal(posed(positions.slice())[11], 0);
});

test('only a single uncut smooth sphere keeps the analytic glass exit across updates', () => {
  const part = { geometry: sphere(12, 8), matrix: mat4.create(), material: { transmission: 1, thickness: 1 } };
  const cube = { geometry: box(0), matrix: mat4.create(), material: {} };
  const cached = cachedGlassTree(true);
  const tree = (...parts) => cached(parts.map(source => ({ ...source, source })), assert.fail);
  mat4.translate(part.matrix, part.matrix, [1, 2, 3]);
  mat4.rotateY(part.matrix, part.matrix, 0.5);
  mat4.scale(part.matrix, part.matrix, [2, 2, 2]);
  const data = tree(part, cube);
  assert.deepEqual([...data.slice(12, 16)], [1, 2, 3, 2]);
  assert.equal(data[10], 24);
  assert.equal(data[9], 1);
  assert.equal(tree(part, cube), data);
  assert.equal(tree(part, { ...part })[15], 0);
  cube.material.alphaMode = 'mask';
  assert.equal(tree(part, cube)[10], 0);
  part.material.normalMap = {};
  assert.equal(tree(part)[15], 0);
  delete part.material.normalMap;
  part.material.doubleSided = true;
  assert.equal(tree(part)[15], 0);
  part.material.doubleSided = false;
  part.geometry.normals[0] = 1;
  assert.equal(tree(part)[15], 0);
  part.geometry.normals[0] = 0;
  assert.equal(tree(part)[15], 2);
  part.clipPlanes = [{ normal: [0, 1, 0], constant: 0 }];
  assert.equal(tree(part)[15], 0);
  delete part.clipPlanes;
  mat4.identity(part.matrix);
  part.matrix[4] = 0.6;
  part.matrix[5] = 0.8;
  assert.equal(tree(part)[15], 0);
  mat4.identity(part.matrix);
  part.matrix[10] = 2;
  assert.equal(tree(part)[15], 0);
  mat4.identity(part.matrix);
  assert.equal(tree(part)[15], 1);
  part.geometry.indices[0]++;
  assert.equal(tree(part)[15], 0);
});

test('WebGL2 reuses layer storage and refreshes changing indirect light samples', () => {
  let uploads = 0;
  let reads = 0;
  let textures = 0;
  const context = new Proxy({
    getParameter: () => 16,
    getUniformLocation: () => ({}),
    isEnabled: () => false,
    createTexture() {
      textures++;
      return {};
    },
    deleteTexture() { textures--; },
    texImage2D() { uploads++; },
    readPixels() { reads++; },
    FRAMEBUFFER_COMPLETE: 1,
    checkFramebufferStatus: () => 1,
  }, { get: (target, name) => target[name] ?? (() => {}) });
  const part = { geometry: box(0), material: {} };
  const batch = { parts: [part], instanceCount: 1, indexCount: 36 };
  const renderer = {
    context, canvas: { width: 48, height: 32 }, renderTargets: new RenderTargetLedger(),
    backend: { bindTextureUnit() {}, setRenderState() {} }, depthReport: {},
    frameDraws: { glass: { batches: [batch], draw() {} }, rayTree: new Float32Array(4096) },
  };
  const draw = () => peelLayers(renderer, [], [], true, assert.fail);
  draw();
  const first = renderer.peelTargets;
  draw();
  assert.equal(renderer.peelTargets, first);
  assert.equal(uploads, 1);
  assert.equal(reads, 0);
  assert.equal(textures, 3);
  renderer.frameDraws.rayTree[8]++;
  draw();
  assert.equal(uploads, 2);
  renderer.frameDraws.rayTree = new Float32Array(4096);
  draw();
  assert.equal(uploads, 3);
  renderer.canvas.width = 64;
  draw();
  assert.notEqual(renderer.peelTargets, first);
  assert.equal(textures, 3);
  assert.equal(renderer.renderTargets.report().totalBytes, 64 * 32 * 12);
  renderer.frameDraws = {};
  draw();
  assert.equal(renderer.peelTargets, null);
  assert.equal(textures, 0);
  assert.equal(renderer.renderTargets.report().totalBytes, 0);
});

test('large rigid assemblies check the last small part under the realtime box budget', () => {
  const geometry = box(0);
  const views = [];
  for (let i = 0; i < 2800; i++) {
    const matrix = mat4.fromTranslation(mat4.create(), [0, 0, 2 * i]);
    const source = { geometry, matrix, material: {}, name: 'block' + i };
    views.push({ ...source, source });
  }
  // A wide floor keeps the assembly in one island, even along its long axis.
  const ground = { ...views[0], name: 'ground', matrix: mat4.fromScaling(mat4.create(), [20000, 1, 12000]) };
  ground.matrix[13] = -1;
  views.unshift({ ...ground, source: ground });
  const last = { ...views.at(-1), name: 'duplicate' };
  views.push({ ...last, source: last });
  for (const accurate of [false, true]) {
    const notes = [];
    const ranks = rankIslands(views, accurate, notes);
    assert.deepEqual(notes, []);
    assert.ok(ranks.get(views.at(-1)).every(value => value === 1));
  }
});

test('a part sweep preserves triangle contacts and reports exhausted work budgets', () => {
  const parts = Array.from({ length: 40 }, (_, index) => {
    const matrix = mat4.fromTranslation(mat4.create(), [index % 3, 0, index % 4]);
    mat4.rotateY(matrix, matrix, index % 5);
    return { matrix, geometry: box(0), material: { doubleSided: true }, name: 'part' + index };
  });
  const find = (smallParts, boxBudget) => drainSteps(findFlushPairsSteps(parts, {}, { smallParts, boxBudget }));
  const sweep = find(true, 1000000);
  assert.ok(sweep.pairs.length > 0);
  assert.equal(sweep.truncated, false);
  assert.deepEqual(sweep.pairs, find(false, 1000000).pairs);
  for (const limit of [0, 1, 100]) {
    const limited = find(true, limit);
    assert.equal(limited.truncated, true);
    assert.equal(limited.boxTests, limit);
    assert.ok(limited.truncatedAt);
  }
});

function tile(name, x, size, side = 1) {
  const matrix = mat4.create();
  matrix[12] = x;
  const positions = new Float32Array(side * side * 9);
  const indices = Uint32Array.from({ length: side * side * 3 }, (_, index) => index);
  for (let index = 0; index < side * side; index++) {
    const u = 4 * (index % side);
    const v = 4 * Math.floor(index / side);
    positions.set([u, v, 0, u + size, v, 0, u, v + size, 0], index * 9);
  }
  return { name, matrix, geometry: { positions, indices }, material: { tag: 'surface' } };
}

test('a mode follows a scene and is explicit about backend support', () => {
  assert.throws(() => coplanarMode('fast'), /realtime.*accurate/);
  for (const mode of ['realtime', 'accurate']) {
    const recipe = {
      format: 'crucible.scene', schemaVersion: 1,
      environment: { resolveCoplanar: mode },
      geometries: [{ id: 'box', type: 'box' }],
      materials: [{ id: 'red', color: [1, 0, 0] }],
      nodes: [{ id: 'panel', geometry: 'box', material: 'red' }],
    };
    const scene = createAgentScene(recipe);
    assert.equal(typeof frameFlushes.get(scene.parts).program, 'function');
    const parts = carryFrameFlush(scene.parts, [...scene.parts]);
    assert.equal(supportsWebGpuGlazeScene(parts).supported, true);
    const actor = { ...parts[0], skin: {} };
    assert.equal(supportsWebGpuGlazeScene(carryFrameFlush(parts, [actor])).supported, true);
    const morphed = { ...parts[0], morph: {} };
    assert.equal(supportsWebGpuGlazeScene(carryFrameFlush(parts, [morphed])).supported, true);
    const assembled = { ...parts[0], assembly: { offset: [0, 1, 0], detailOffset: [0, 0.25, 0] } };
    assert.equal(supportsWebGpuGlazeScene(carryFrameFlush(parts, [assembled])).supported, true);
    const options = { resolveCoplanar: coplanarMode(mode), hdr: true };
    const light = { ...parts[0], material: { alphaMode: 'add' } };
    const glass = { ...parts[0], material: { transmission: 1, thickness: 0.25, roughness: 0.45 } };
    assert.equal(supportsWebGpuGlazeScene([light, glass], options).supported, true);
    const fromEnvironment = { hdr: true, environment: { resolveCoplanar: mode } };
    assert.equal(supportsWebGpuGlazeScene([light, glass], fromEnvironment).supported, true);
    assert.equal(supportsWebGpuGlazeScene([light, glass], { hdr: true }).supported, true);
    const sampledActor = { ...tile('sampled-actor', 0, 1), crowd: {} };
    setCrowdFlushSampler(sampledActor.crowd, part => part.geometry.positions);
    assert.equal(supportsWebGpuGlazeScene([sampledActor], fromEnvironment).supported, true);
    assert.equal(supportsWebGpuGlazeScene([sampledActor], { ...fromEnvironment, resolveCoplanar: false }).supported, true);
    setCrowdFlushSampler(sampledActor.crowd, null);
    assert.equal(supportsWebGpuGlazeScene([sampledActor], { ...fromEnvironment, resolveCoplanar: false }).supported, false);
    const sheets = Array.from({ length: 257 }, (_, i) => tile('sheet' + i, 0, 0.1));
    const renderer = {
      canvas: { width: 640, height: 480 }, device: { limits: { maxTextureArrayLayers: 256 } },
      batches: [{ parts: sheets, alphaMode: 'blend', indexCount: 3, instanceCount: 257 }],
      frameFlush: { mode }, samples: 4, viewProjection: mat4.create(),
    };
    const layer = renderer.batches[0];
    for (const alphaMode of ['add', 'blend']) {
      renderer.batches.push({ ...layer, alphaMode, blendMode: alphaMode + '-overlay' });
    }
    assert.deepEqual(layerPlan(renderer).batches, [layer]);
    if (mode === 'accurate') {
      assert.equal(layerPlan(renderer).bound, 257);
      sheets.pop();
      renderer.batches[0].instanceCount--;
      assert.equal(layerPlan(renderer).bound, 256);
      for (const [i, sheet] of sheets.entries()) sheet.matrix[12] = (i % 8) * 0.2 - 0.8;
      assert.equal(layerPlan(renderer).bound, 32);
    } else assert.equal(layerPlan(renderer).bound, 257);
  }
});

test('a reverse chain uses wide ranks and cycles are reported', () => {
  const count = 1024;
  const edges = [];
  for (let i = count - 1; i > 0; i--) edges.push(i - 1, i);
  const result = wideRanks(new Uint32Array(count), edges);
  assert.equal(result.ranks[count - 1], 1023);
  assert.ok(result.overflow.every(value => value === 0));
  assert.deepEqual([...wideRanks(new Uint32Array(3), [0, 1, 1, 0]).overflow], [1, 1, 0]);
  const stack = Array.from({ length: 65 }, (_, index) => tile('copy' + index, 0, 1));
  const notes = [];
  const ranked = rankIslands(stack, true, notes);
  assert.deepEqual(notes, []);
  assert.equal(ranked.get(stack[64])[0], 64);
});

test('three islands preserve the last contact of each 4096-triangle panel in both modes', () => {
  const parts = [];
  for (let i = 0; i < 3; i++) parts.push(tile('wall' + i, i * 1000, 2, 64), tile('panel' + i, i * 1000, 1, 64));
  for (const accurate of [true, false]) {
    const notes = [];
    const ranks = rankIslands(parts, accurate, notes);
    assert.deepEqual(notes, []);
    assert.equal(ranks.size, 3);
    for (const values of ranks.values()) assert.ok(values.length === 4096 && values.every(rank => rank === 1));
  }
});

test('alternating ranks share two opaque draws without changing a transparent or source order', () => {
  const { indices } = tile('panel', 0, 1, 24).geometry;
  const original = indices.slice();
  const ranks = Uint32Array.from({ length: 576 }, (_, index) => 1 - index % 2);
  const opaque = orderedRuns(ranks, indices, false);
  assert.deepEqual(opaque.ranges, [{ start: 0, count: 864, rank: 1 }, { start: 864, count: 864, rank: 0 }]);
  assert.deepEqual([...opaque.indices.slice(0, 6)], [0, 1, 2, 6, 7, 8]);
  assert.equal(orderedRuns(ranks, indices, true).ranges.length, 576);
  assert.deepEqual(indices, original);
});

test('realtime reports an oversized pose and accurate refuses incomplete output', () => {
  for (const mode of ['realtime', 'accurate']) {
    const part = tile('crowd', 0, 1);
    part.crowd = {};
    part.geometry.positions = new Float32Array(786433 * 3);
    const parts = [part];
    coplanarMode(mode)(parts);
    const renderer = { batches: [{ parts, instanceCount: 1 }] };
    const resolve = () => frameFlushes.get(parts)(renderer, {}, {});
    if (mode === 'accurate') assert.throws(resolve, /crowd.*realtime/);
    else resolve();
    assert.equal(renderer.depthReport.leftovers[0].reason, 'unchecked');
  }
});

test('adaptive layers keep the accurate bound and reject excessive work before dispatch', () => {
  assert.equal(layerBudget(false, 12, 160 * 128, 12, 6), 12);
  assert.equal(layerBudget(false, 1024, 4096 * 4096, 4096, 1024), 4);
  assert.equal(layerBudget(true, 1024, 4096, 1024, 1), 1024);
  assert.throws(() => layerBudget(true, 65536, 4096, 65536, 1), /work budget.*realtime/);
  const device = { limits: { maxStorageBufferBindingSize: 128 * 1048576 } };
  const renderer = { canvas: { width: 1920, height: 1080 }, device, samples: 4 };
  assert.equal(depthBlock(renderer, 0), null);
  renderer.samples = 1;
  renderer.memoryBudgetMiB = 64;
  assert.equal(depthBlock(renderer, 8 * 1048576), null);
});

test('sampled crowds and mapped transmissive poses draw with or without an explicit depth mode', () => {
  const actor = { ...tile('actor', 0, 1), crowd: {} };
  const options = { hdr: true, resolveCoplanar: coplanarMode('accurate') };
  assert.equal(supportsWebGpuGlazeScene([actor], options).supported, false);
  setCrowdFlushSampler(actor.crowd, part => part.geometry.positions);
  assert.equal(supportsWebGpuGlazeScene([actor], options).supported, true);
  assert.equal(supportsWebGpuGlazeScene([actor]).supported, true);
  setCrowdFlushSampler(actor.crowd, null);
  assert.equal(supportsWebGpuGlazeScene([actor], options).supported, false);
  assert.equal(supportsWebGpuGlazeScene([actor]).supported, false);
  const glass = tile('glass', 0, 1);
  glass.material = { transmission: 1, thickness: 0.5, map: { image: { width: 2, height: 2 } } };
  glass.morph = { weights: new Float32Array([1]) };
  assert.equal(supportsWebGpuGlazeScene([glass], options).supported, true);
  assert.equal(supportsWebGpuGlazeScene([glass], { hdr: true }).supported, true);
});

test('ray tree skips transparent objects, encodes exits and refreshes moved vertices', () => {
  const left = tile('left', -5, 1);
  const right = tile('right', 5, 1);
  const film = tile('film', 0, 1);
  film.material.alphaMode = 'blend';
  const views = [film, right, left].map(source => ({ ...source, source }));
  const cache = cachedGlassTree(true);
  const data = cache(views, assert.fail);
  assert.equal(cache(views, assert.fail), data);
  left.material.emission = 2;
  assert.notEqual(cache(views, assert.fail), data);
  assert.equal(data[0], 3);
  assert.equal(data[16 + 15], 4);
  assert.equal(data[32], -5);
  assert.equal(data[48], 5);
  right.matrix[12] = -8;
  assert.equal(cache(views, assert.fail)[32], -8);
  const large = tile('large', 0, 1, 182);
  const calls = [];
  glassTree([{ ...large, source: large }], false, name => calls.push(name));
  assert.deepEqual(calls, ['glass ray geometry']);
});

test('the ordered path follows the camera and rejects intersections or motion', () => {
  const front = tile('near', 0, 1);
  const back = tile('far', 0, 1);
  front.matrix[14] = -2;
  back.matrix[14] = -4;
  const renderer = { view: mat4.create() };
  const batches = [{ parts: [front, back] }];
  const slots = () => sheetOrder(renderer, batches)?.map(entry => entry.slot);
  assert.deepEqual(slots(), [1, 0]);
  mat4.lookAt(renderer.view, [0, 0, -6], [0, 0, 0], [0, 1, 0]);
  assert.deepEqual(slots(), [0, 1]);
  front.geometry.positions[2] = -3;
  assert.equal(sheetOrder(renderer, batches), null);
  front.geometry.positions[2] = 0;
  front.skin = {};
  assert.equal(sheetOrder(renderer, batches), null);
  assert.equal(layerBudget(false, 96, 128 * 160, 96, 1), 96);
});

test('glass ray material data follows maps and moving clip planes', () => {
  const wall = tile('wall', 0, 1);
  wall.geometry.uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
  wall.material.map = { image: { width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) } };
  wall.clipPlanes = [{ normal: [1, 0, 0], constant: 0 }];
  const views = [{ ...wall, source: wall }];
  const cache = cachedGlassTree(false);
  const data = cache(views, assert.fail);
  assert.deepEqual(Array.from(data.slice(data[2] * 4, data[2] * 4 + 4)), [1, 0, 0, 1]);
  assert.equal(data[3], 2);
  wall.clipPlanes[0].constant = 2;
  const updated = cache(views, assert.fail);
  assert.notEqual(updated, data);
  assert.equal(updated[updated[4] * 4 + 7], 2);
  assert.equal(cachedGlassTree(true)(views, assert.fail)[3], 5);
});

test('a small deep frame can finish exactly and strict realtime rejects invalid policy', () => {
  assert.equal(layerBudget(false, 256, 160 * 128 * 4, 256, 128), 256);
  const parts = [];
  coplanarMode('realtime', { exactLayers: true })(parts);
  assert.equal(frameFlushes.get(parts).exactLayers, true);
  assert.throws(() => coplanarMode('realtime', { exactLayers: 1 }), /boolean/);
  const device = { limits: { maxStorageBufferBindingSize: 32 * 1048576 } };
  const renderer = { canvas: { width: 160, height: 128 }, device, samples: 4 };
  assert.equal(blockCapacity(renderer, 0, 256), 32);
  assert.equal(blockCapacity(renderer, 0, 20), 16);
  assert.equal(blockCapacity(renderer, 0, 12), 8);
  renderer.memoryBudgetMiB = 2;
  assert.equal(blockCapacity(renderer, 0, 256), 0);
});

test('4K glass can discard screen-space exits and reuse the same two depth strips', () => {
  const glass = tile('shell', 0, 1);
  Object.assign(glass.material, { thickness: 0.25, transmission: 1 });
  const device = { limits: { maxTextureArrayLayers: 2, maxStorageBufferBindingSize: 128 * 1048576 } };
  for (const mode of ['realtime', 'accurate']) {
    const renderer = {
      device, samples: 4, canvas: { width: 3840, height: 2160 }, frameFlush: { mode },
      batches: [{ parts: [glass], instanceCount: 1, indexCount: 3, glass: true }],
      rayTree: new Float32Array(4096),
    };
    const full = layerPlan(renderer);
    assert.equal(full.compact, true);
    assert.equal(full.rows, 0);
    renderer.memoryBudgetMiB = 64;
    const plan = layerPlan(renderer);
    assert.equal(plan.compact, true);
    assert.ok(plan.rows > 0 && plan.rows < 2160);
    assert.ok(plan.rows * 3840 * 32 + renderer.rayTree.byteLength <= 64 * 1048576);
    renderer.memoryBudgetMiB = 0.01;
    assert.match(layerPlan(renderer).reason, /smaller frame/);
  }
});

test('off-screen media carry their own indices and diffuse history resets on motion', () => {
  const floor = tile('floor', 0, 1);
  const lamp = tile('lamp', -50, 200);
  lamp.matrix[13] = -50;
  lamp.matrix[14] = 1;
  lamp.material.emission = 2;
  lamp.material.emissiveColor = [1, 0, 0];
  const shell = tile('glass', 20, 1);
  Object.assign(shell.material, { transmission: 0.9, ior: 1.6, thickness: 0.5 });
  const views = [floor, lamp, shell].map(source => ({ ...source, source }));
  for (const accurate of [false, true]) {
    const cache = cachedGlassTree(accurate);
    const data = cache(views, assert.fail);
    assert.equal(data[7], 1);
    assert.equal(data[data[5] * 4 + 8], 1);
    assert.equal(data[data[5] * 4 + 9], Math.fround(1.6));
    const firstCount = data[8];
    assert.ok(data[data[6] * 4] > 1.9);
    assert.equal(cache(views, assert.fail), data);
    assert.ok(data[8] > firstCount);
    lamp.matrix[14] = -1;
    const moved = cache(views, assert.fail);
    assert.equal(moved[8], firstCount);
    assert.equal(moved[moved[6] * 4], 0);
    lamp.matrix[14] = 1;
  }
});

test('the same crowd parameters generate both shaders and reject invalid offsets', () => {
  const transform = crowdTransform({ joint: 2, stride: 4, spacing: [0, 0, 1] });
  assert.match(transform.glsl, /jointMatrix\(2 \+ 4 \* gl_InstanceID\)/);
  assert.match(transform.wgsl, /palette\[2u \+ 4u/);
  for (const spec of [{ stride: -1 }, { joint: 0.25 }, { spacing: [0, NaN, 1] }, { code: 'anything' }]) {
    assert.throws(() => crowdTransform(spec), /joint and stride/);
  }
});
