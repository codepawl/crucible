import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4, vec3 } from 'gl-matrix';
import { readFileSync } from 'node:fs';
import { createFragmentShader } from '../src/shaders.js';
import { CASCADE_FUNCTIONS_WGSL } from '../src/glaze-webgpu-cascades.js';
import { HARD_TAP_SPACING_LITERAL, HARD_TAP_SPACING_TEXELS } from '../src/cascade-filter.js';
import { CascadedShadows, cascadeSplitDistances, createCascadedShadows, planCascadeSplits, resolveSceneFileCascades, writeCascadeMatrix } from '../src/cascaded-shadows.js';

const TOWARD_LIGHT = vec3.normalize(vec3.create(), [-0.7, 0.8, 0.35]);
const RESOLUTION = 2048;
const CASTER_REACH = 200;

function projectedPoint(matrix, point) {
  return vec3.transformMat4(vec3.create(), point, matrix);
}

test('split distances grow, end at the far plane and sit between a uniform and a logarithmic split', () => {
  const splits = cascadeSplitDistances(4, 0.1, 100, 0.7);
  assert.equal(splits.length, 4);
  assert.equal(splits[3], 100);
  for (let index = 1; index < splits.length; index++) assert.ok(splits[index] > splits[index - 1]);
  const uniformFirst = 0.1 + (100 - 0.1) / 4;
  assert.ok(splits[0] < uniformFirst, 'the first slice is shorter than a uniform one');
  assert.ok(splits[0] > 0.1);
});

test('one cascade covers the whole range', () => {
  assert.deepEqual(cascadeSplitDistances(1, 0.5, 80), [80]);
});

test('a cascade matrix maps its own sphere inside the depth map', () => {
  const sphere = { center: [3, 1, -20], radius: 12 };
  const matrix = mat4.create();
  const { texel, range } = writeCascadeMatrix(matrix, sphere, TOWARD_LIGHT, RESOLUTION, CASTER_REACH);
  assert.ok(Math.abs(texel - 24 / RESOLUTION) < 1e-12);
  assert.ok(range > CASTER_REACH);
  const centre = projectedPoint(matrix, sphere.center);
  assert.ok(Math.abs(centre[0]) < 2 / RESOLUTION * 1.01 && Math.abs(centre[1]) < 2 / RESOLUTION * 1.01, 'the centre stays within a texel of the middle');
  const towardCamera = projectedPoint(matrix, vec3.scaleAndAdd(vec3.create(), sphere.center, TOWARD_LIGHT, 150));
  assert.ok(towardCamera[2] > -1 && towardCamera[2] < 1, 'a caster far toward the light is inside the depth range');
});

test('moving the slice by less than a texel leaves the matrix unchanged, so edges do not crawl', () => {
  const first = mat4.create();
  const second = mat4.create();
  const sphere = { center: [3, 1, -20], radius: 12 };
  writeCascadeMatrix(first, sphere, TOWARD_LIGHT, RESOLUTION, CASTER_REACH);
  const texel = 24 / RESOLUTION;
  const nudged = { center: [3 + texel * 0.01, 1, -20], radius: 12 };
  writeCascadeMatrix(second, nudged, TOWARD_LIGHT, RESOLUTION, CASTER_REACH);
  assert.deepEqual([...second], [...first]);
  const far = { center: [3 + texel * 5, 1, -20], radius: 12 };
  writeCascadeMatrix(second, far, TOWARD_LIGHT, RESOLUTION, CASTER_REACH);
  assert.notDeepEqual([...second], [...first]);
});

test('a vertical light still gets a valid view', () => {
  const matrix = mat4.create();
  writeCascadeMatrix(matrix, { center: [0, 0, 0], radius: 5 }, [0, 1, 0], RESOLUTION, CASTER_REACH);
  assert.ok([...matrix].every(Number.isFinite));
});

test('options are checked', () => {
  assert.throws(() => createCascadedShadows({ count: 0 }), /cascade count/);
  assert.throws(() => createCascadedShadows({ count: 5 }), /cascade count/);
  assert.throws(() => createCascadedShadows({ count: 2.5 }), /cascade count/);
  assert.throws(() => createCascadedShadows({ resolution: 100 }), /cascade resolution/);
  assert.throws(() => createCascadedShadows({ maximumDistance: -1 }), /maximumDistance/);
  assert.throws(() => createCascadedShadows({ splitLambda: 2 }), /splitLambda/);
  assert.ok(createCascadedShadows({ count: 4 }) instanceof CascadedShadows);
});

test('the cascade shader replaces the classic sun map and a plain shader has no trace of it', () => {
  const cascaded = createFragmentShader(['cascadedShadows']);
  assert.match(cascaded, /#define shadowVisibility\(normal\) cascadeVisibility\(normal\)/);
  const plain = createFragmentShader([]);
  assert.doesNotMatch(plain, /cascadeVisibility|cascadeShadowMap/);
  assert.doesNotMatch(plain, /#define shadowVisibility/);
});

test('an update redraws only the slices whose matrix changed, and every slice when a caster changed', () => {
  const context = new Proxy({}, { get: (target, name) => (name in target ? target[name] : () => ({})) });
  const drawnLayers = [];
  const renderer = { context, renderTargets: { record() {} }, drawShadowCasters: matrix => drawnLayers.push(matrix[0]) };
  const cascades = createCascadedShadows({ count: 3, resolution: 256 });
  const setMatrices = firstValues => {
    firstValues.forEach((value, layer) => cascades.matrices.fill(value, layer * 16, layer * 16 + 16));
    cascades.fitToCamera = () => cascades.matrices.some((value, index) => value !== cascades.drawnMatrices[index]);
  };
  setMatrices([1, 2, 3]);
  cascades.update(renderer, false);
  assert.deepEqual(drawnLayers.splice(0), [1, 2, 3]);
  cascades.update(renderer, false);
  assert.deepEqual(drawnLayers.splice(0), [], 'nothing moved');
  setMatrices([1, 2, 4]);
  cascades.update(renderer, false);
  assert.deepEqual(drawnLayers.splice(0), [4], 'only the moved slice');
  cascades.update(renderer, true);
  assert.deepEqual(drawnLayers.splice(0), [1, 2, 4], 'a changed caster redraws every slice');
});

test('a far slice that drifts toward the light keeps its map, because the wide fit also reaches further on the light side', () => {
  const cascades = createCascadedShadows({ count: 2, resolution: 2048 });
  const sphereAlongLight = distance => ({ center: TOWARD_LIGHT.map(value => value * distance), radius: 80 });
  cascades.chooseFit(1, sphereAlongLight(0), TOWARD_LIGHT);
  const wide = cascades.chooseFit(1, sphereAlongLight(1), TOWARD_LIGHT);
  assert.equal(cascades.chooseFit(1, sphereAlongLight(4), TOWARD_LIGHT), wide, 'a drift toward the light stays covered');
});

test('a moving camera keeps a far slice\'s map until the slice leaves it, and a stopped camera settles on the exact fit', () => {
  const cascades = createCascadedShadows({ count: 2, resolution: 2048 });
  const sphereAt = x => ({ center: [x, 0, -100], radius: 80 });
  const exact = cascades.chooseFit(1, sphereAt(0), TOWARD_LIGHT);
  assert.equal(exact.radius, 80, 'the first fit is exact');
  const wide = cascades.chooseFit(1, sphereAt(2), TOWARD_LIGHT);
  assert.ok(wide.radius > 80, 'the first move draws wider than needed');
  const kept = cascades.chooseFit(1, sphereAt(6), TOWARD_LIGHT);
  assert.equal(kept, wide, 'a small move stays inside the wide map');
  const redrawn = cascades.chooseFit(1, sphereAt(60), TOWARD_LIGHT);
  assert.notEqual(redrawn, wide, 'a large move leaves it');
  const settled = cascades.chooseFit(1, sphereAt(60), TOWARD_LIGHT);
  assert.equal(settled.radius, 80, 'a camera that stopped gets the exact fit');
  assert.equal(cascades.chooseFit(0, sphereAt(0), TOWARD_LIGHT).radius, 80);
  assert.equal(cascades.chooseFit(0, sphereAt(3), TOWARD_LIGHT).radius, 80, 'the nearest slice always fits exactly');
});

test('a view that reaches past maximumDistance gets a far slice that ends at the receiver reach', () => {
  const near = planCascadeSplits(3, 0.5, 120, 150);
  assert.equal(near.farLayer, false, 'a view inside maximumDistance keeps its three near slices');
  assert.deepEqual(near.splits, cascadeSplitDistances(3, 0.5, 120));
  const far = planCascadeSplits(3, 0.5, 3000, 150);
  assert.equal(far.farLayer, true);
  assert.equal(far.splits.length, 4);
  assert.deepEqual(far.splits.slice(0, 3), cascadeSplitDistances(3, 0.5, 150), 'the near slices keep their sharpness');
  assert.equal(far.splits[3], 3000);
  assert.equal(planCascadeSplits(4, 0.5, 3000, 150).splits.length, 4, 'four slices stay four layers, the last one the far slice');
  assert.equal(planCascadeSplits(1, 0.5, 3000, 150).splits.length, 2);
});

function farViewRenderer({ planeFar, boundsExtent }) {
  const projection = mat4.perspective(mat4.create(), 1, 16 / 9, 0.5, planeFar);
  const view = mat4.lookAt(mat4.create(), [0, 20, 300], [0, 20, -planeFar], [0, 1, 0]);
  const inverseViewProjection = mat4.invert(mat4.create(), mat4.multiply(mat4.create(), projection, view));
  return {
    world: true,
    activeLightDirection: [0.7, 0.4, 0.3],
    shadowBounds: { target: [0, 150, -400], extent: boundsExtent },
    inverseViewProjection,
    view,
    viewForward: [0, 0, -1],
  };
}

test('far terrain inside the scene bounds falls inside the last shadow slice, not past every slice', () => {
  const cascades = createCascadedShadows({ count: 3 });
  cascades.fitToCamera(farViewRenderer({ planeFar: 8000, boundsExtent: 2300 }));
  assert.equal(cascades.layerCount, 4);
  const lastSplit = cascades.splits[3];
  assert.ok(lastSplit > 2000, `the far slice reaches the far slope (view depth ${lastSplit})`);
  const farSlopeDepth = 1200;
  assert.ok(farSlopeDepth < lastSplit && farSlopeDepth > cascades.splits[2], 'a slope 1200 m away belongs to the far slice');
  assert.ok(cascades.ranges[3] > 2300, 'casters up to the scene radius toward the sun reach the far slice');
});

test('a scene that fits inside maximumDistance keeps the layer count it asked for', () => {
  const cascades = createCascadedShadows({ count: 3 });
  cascades.fitToCamera(farViewRenderer({ planeFar: 100, boundsExtent: 60 }));
  assert.equal(cascades.layerCount, 3);
});

// A room lit through windows (#3379): the file scene gives no shadow bounds, so the sun's view is the 7 m studio box at the origin.
function interiorRenderer({ shadowBounds = {}, sceneBounds, world = false }) {
  const projection = mat4.perspective(mat4.create(), 0.7, 16 / 9, 0.05, 2000);
  const view = mat4.lookAt(mat4.create(), [2.5, 1.1, 4.5], [1, 1.2, -1.7], [0, 1, 0]);
  const inverseViewProjection = mat4.invert(mat4.create(), mat4.multiply(mat4.create(), projection, view));
  return {
    world,
    activeLightDirection: [0.87, 0.48, 0.08],
    shadowBounds,
    inverseViewProjection,
    view,
    viewForward: [-0.23, 0.01, -0.97],
    receiverBounds: () => sceneBounds,
  };
}

const ROOM_BOUNDS = { minimum: [-4, -0.1, -9], maximum: [6, 4, 6] };

test('a closed room is shadowed to its far wall, not only to the edge of the default 7 m view', () => {
  const cascades = createCascadedShadows({ count: 1 });
  const renderer = interiorRenderer({ sceneBounds: ROOM_BOUNDS });
  cascades.fitToCamera(renderer);
  const farWallDepth = 4.5 + 9;
  assert.ok(cascades.splits[0] >= farWallDepth, `the slice reaches the far wall at ${farWallDepth} m (ends at ${cascades.splits[0].toFixed(2)} m), so no wall past it reads as sunlit`);
});

test('explicit shadow bounds still end the far slice, and a scene with no bounds keeps the default view', () => {
  const explicit = createCascadedShadows({ count: 1 });
  explicit.fitToCamera(interiorRenderer({ shadowBounds: { target: [0, 1, 0], extent: 3.5 }, sceneBounds: ROOM_BOUNDS }));
  assert.ok(explicit.splits[0] < 10, `bounds the scene file wrote are respected (ends at ${explicit.splits[0].toFixed(2)} m)`);
  const unknown = createCascadedShadows({ count: 1 });
  unknown.fitToCamera(interiorRenderer({ sceneBounds: null }));
  assert.equal(unknown.splits[0], explicit.splits[0], 'a scene with no bounds falls back to the default view');
});

test('a world scene that writes no bounds keeps its world view instead of stretching to its terrain', () => {
  const cascades = createCascadedShadows({ count: 1 });
  cascades.fitToCamera(interiorRenderer({ world: true, sceneBounds: { minimum: [-3000, -1, -3000], maximum: [3000, 50, 3000] } }));
  assert.equal(cascades.layerCount, 1, 'terrain bounds add no far layer');
  assert.ok(cascades.splits[0] < 100, `the slice still ends inside the world view (${cascades.splits[0].toFixed(1)} m)`);
});

test('soft sun cascades bias uphill taps against the receiver plane, keep the centre blocker check and allow 48-texel penumbras', () => {
  const shader = createFragmentShader(['cascadedShadows']);
  assert.match(shader, /slopePerTexel/, 'soft cascades adjust uphill taps along the receiver slope');
  assert.match(shader, /centerStored/, 'the centre texel is included so thin casters are not skipped');
  assert.match(shader, /clamp\([^;]+,\s*1\.0,\s*48\.0\)/, 'close slices can widen penumbras past 24 texels');
  assert.match(shader, /clamp\(normalCosine,\s*0\.25,\s*1\.0\)/, 'grazing normal offsets are clamped so wall shadows stay put');
});

test('scene files enable soft sun cascades automatically unless shadowCascades is set to 0', () => {
  assert.equal(resolveSceneFileCascades({}, {}, { extent: 10 }), undefined, 'plain scenes keep the single map');
  assert.equal(resolveSceneFileCascades({ shadowCascades: 0 }, { sunAngularRadius: 0.015 }, { extent: 10 }), undefined, 'explicit 0 keeps the single hard map');
  assert.equal(resolveSceneFileCascades({ shadowCascades: 2 }, {}, {}).count, 2, 'numeric shadowCascades honours its slice count');
  assert.equal(resolveSceneFileCascades({ shadowCascades: { count: 4 } }, {}, {}).count, 4);
  const interior = resolveSceneFileCascades({}, { sunAngularRadius: 0.015 }, { extent: 10 });
  assert.equal(interior.count, 1, 'an interior with a soft sun gets one cascade slice');
  const outdoor = resolveSceneFileCascades({}, { sunAngularRadius: 0.015 }, { extent: 80 });
  assert.equal(outdoor.count, 3, 'a wide scene with a soft sun gets three cascade slices');
  for (const file of ['src/file-scene.js', 'src/showcase.js']) {
    assert.match(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /resolveSceneFileCascades/);
  }
});

// The depth map stores the floor at the depth of the floor point each tap lands on, so a tap two or three texels from the centre
// sees a floor that is nearer to the sun when the sun is low. This reads that depth straight from the slice matrix.
function floorDepthAtTexelOffset(matrix, centreClip, offsetTexels, resolution) {
  const inverse = mat4.invert(mat4.create(), matrix);
  const clipX = centreClip[0] + (offsetTexels[0] * 2) / resolution;
  const clipY = centreClip[1] + (offsetTexels[1] * 2) / resolution;
  const near = vec3.transformMat4(vec3.create(), [clipX, clipY, -1], inverse);
  const far = vec3.transformMat4(vec3.create(), [clipX, clipY, 1], inverse);
  const along = near[1] / (near[1] - far[1]);
  const hit = vec3.lerp(vec3.create(), near, far, along);
  return projectedPoint(matrix, hit)[2] * 0.5 + 0.5;
}

test('hard cascade taps follow the receiver plane, so a flat floor under a 20 degree sun draws no acne (#4416)', () => {
  const towardLight = vec3.normalize(vec3.create(), [0.78, 0.34, 0.52]);
  const matrix = mat4.create();
  const { texel, range } = writeCascadeMatrix(matrix, { center: [0, 0, 0], radius: 6 }, towardLight, RESOLUTION, CASTER_REACH);
  const normal = [0, 1, 0];
  const cosine = vec3.dot(normal, towardLight);
  const oldBias = (texel / range) * (1 + 2 * (1 - cosine));
  const centreClip = projectedPoint(matrix, [0, 0, 0]);
  const centreDepth = centreClip[2] * 0.5 + 0.5;
  // The same plane slope the shader computes: the sun-view axes dotted with the normal, per texel, over the cosine.
  const uAxis = vec3.normalize(vec3.create(), [matrix[0], matrix[4], matrix[8]]);
  const vAxis = vec3.normalize(vec3.create(), [matrix[1], matrix[5], matrix[9]]);
  const slopeScale = Math.min(1 / Math.max(cosine, 0.05), 4);
  const slopePerTexel = [vec3.dot(uAxis, normal), vec3.dot(vAxis, normal)].map(component => (component * texel * slopeScale) / range);
  let deepestRise = 0;
  for (let row = -1; row <= 1; row++) {
    for (let column = -1; column <= 1; column++) {
      const offset = [column * HARD_TAP_SPACING_TEXELS, row * HARD_TAP_SPACING_TEXELS];
      const tapRise = centreDepth - floorDepthAtTexelOffset(matrix, centreClip, offset, RESOLUTION);
      const planeOffset = Math.min(offset[0] * slopePerTexel[0] + offset[1] * slopePerTexel[1], 0);
      assert.ok(Math.abs(planeOffset + Math.max(tapRise, 0)) < 1e-6, `tap ${column},${row} lowers its depth by the rise of the floor (${planeOffset} against ${-tapRise})`);
      deepestRise = Math.max(deepestRise, tapRise);
    }
  }
  assert.ok(deepestRise > oldBias * 1.5, `the old constant bias (${oldBias}) sat below the floor rise at the outer taps (${deepestRise}), which was the acne`);
});

test('both backends draw the hard cascade taps with the receiver-plane depth and the same tap spacing (#4416)', () => {
  const glsl = createFragmentShader(['cascadedShadows']);
  for (const [name, source] of [['WebGL2', glsl], ['WebGPU', CASCADE_FUNCTIONS_WGSL]]) {
    assert.match(source, /cascadeSlopePerTexel\(layer, normal/, `${name} reads the receiver slope`);
    assert.match(source, /projected\.z - bias \+ min\(dot\(offsetTexels, slopePerTexel\), 0\.0\)/, `${name} lowers the depth of uphill taps on the hard path`);
    assert.ok(source.includes(`* ${HARD_TAP_SPACING_LITERAL};`), `${name} spaces the taps by the shared constant`);
  }
  assert.equal(HARD_TAP_SPACING_TEXELS, 2.5);
});

test('static shadow cascade cache reuses static depth layers across dynamic-only frames and rebuilds on static changes (#4144)', () => {
  assert.throws(() => createCascadedShadows({ cacheStatic: 'invalid' }), /cascade cacheStatic/);

  const staticA = { name: 'staticA', castShadow: true, floor: false };
  const staticB = { name: 'staticB', castShadow: true, floor: false };
  const staticC = { name: 'staticC', castShadow: true, floor: false };
  const dynamicOne = { name: 'dynamicOne', castShadow: true, floor: false };
  const batches = [staticA, staticB, staticC, dynamicOne];

  const blitCalls = [];
  const drawCalls = [];
  const context = new Proxy({
    blitFramebuffer(...args) { blitCalls.push(args); },
  }, { get: (target, name) => (name in target ? target[name] : () => ({})) });
  const backend = {
    name: 'webgl2',
    context,
    createFramebufferTarget() { return {}; },
    activeTextureUnit() {},
    createTextureArray() { return { kind: 'tex' }; },
    createFramebuffer() { return { kind: 'fb' }; },
    deleteTexture() {},
    deleteFramebuffer() {},
    beginDepthOnlyPass() {},
    bindDepthTextureLayer() {},
    bindCanvasTarget() {},
  };
  const renderer = {
    context,
    backend,
    batches,
    updateBatches: new Set(),
    partsMoveCount: 0,
    activeLightDirection: [1, 2, 1],
    assemblyAmount: 0,
    windState: { time: 0, strength: 0.3 },
    renderTargets: { record() {}, release() {} },
    drawShadowCasters(matrix) {
      drawCalls.push({ layerKey: matrix[0], drawn: renderer.batches.map(batch => batch.name) });
    },
  };

  const cascades = createCascadedShadows({ count: 2, resolution: 256, cacheStatic: 'auto' });
  [1, 2].forEach((value, layer) => cascades.matrices.fill(value, layer * 16, layer * 16 + 16));
  cascades.fitToCamera = () => cascades.matrices.some((value, index) => value !== cascades.drawnMatrices[index]);

  // Initial static render establishes the baseline batches snapshot.
  cascades.update(renderer, true);
  assert.equal(cascades.staticTexture, null, 'pure-static scenes allocate no static cache');

  // Frame 2: dynamicOne moves for the first time -> promotes to dynamicShadowBatches and builds static layers once.
  drawCalls.length = 0;
  renderer.updateBatches = new Set([dynamicOne]);
  renderer.partsMoveCount = 1;
  cascades.update(renderer, true);
  assert.equal(cascades.staticDrawCount, 2, 'populates both static cascade layers once');
  assert.equal(cascades.staticReuseCount, 0);
  assert.equal(cascades.dynamicDrawCount, 2);
  assert.equal(blitCalls.length, 2);
  assert.deepEqual(drawCalls[0].drawn, ['staticA', 'staticB', 'staticC']);
  assert.deepEqual(drawCalls[1].drawn, ['dynamicOne']);

  // Frame 3: only the already-known dynamic batch moves -> static layers are reused with zero static batch draws.
  drawCalls.length = 0;
  blitCalls.length = 0;
  renderer.updateBatches = new Set([dynamicOne]);
  renderer.partsMoveCount = 2;
  cascades.update(renderer, true);
  assert.equal(cascades.staticDrawCount, 2, 'zero static redraws on dynamic-only frame');
  assert.equal(cascades.staticReuseCount, 2, 'both static cascade layers reused via depth blit');
  assert.equal(cascades.dynamicDrawCount, 4);
  assert.equal(blitCalls.length, 2);
  assert.deepEqual(drawCalls.map(entry => entry.drawn), [['dynamicOne'], ['dynamicOne']]);

  // Frame 4: directional light change forces a full static rebuild.
  drawCalls.length = 0;
  renderer.activeLightDirection = [2, 3, 1];
  cascades.update(renderer, true);
  assert.equal(cascades.staticDrawCount, 4);
  assert.deepEqual(drawCalls[0].drawn, ['staticA', 'staticB', 'staticC']);

  // Replacing renderer.batches resets tracked dynamic batches cleanly.
  renderer.batches = [...batches];
  cascades.update(renderer, true);
  assert.equal(cascades.dynamicShadowBatches.size, 0);

  // cacheStatic: false disables static layer allocation and runs the classic single-pass path.
  const uncached = createCascadedShadows({ count: 2, resolution: 256, cacheStatic: false });
  [1, 2].forEach((value, layer) => uncached.matrices.fill(value, layer * 16, layer * 16 + 16));
  uncached.fitToCamera = () => uncached.matrices.some((value, index) => value !== uncached.drawnMatrices[index]);
  renderer.updateBatches = new Set([dynamicOne]);
  renderer.partsMoveCount = 3;
  uncached.update(renderer, true);
  assert.equal(uncached.staticTexture, null);
  assert.equal(uncached.staticReuseCount, 0);
});
