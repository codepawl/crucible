import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mat4, vec3 } from 'gl-matrix';
import {
  box,
  circle,
  cone,
  cylinder,
  grid,
  icoSphere,
  sphere,
  torus,
} from '../src/geometry.js';
import {
  capsule,
  plane,
  sizedBox,
  sizedCylinder,
} from '../src/geometry-v2.js';
import { createSceneBvhCache } from '../src/scene-bvh-cache.js';
import { requireV2ConstraintSolver } from '../src/object-data-hooks.js';
import {
  bakeDimensionsIntoGeometry,
  compileGeoDescriptor,
  compileSceneV2,
  CONSTRAINTS_V2_CAPABILITIES,
  estimateGeoBounds,
  estimateGeoVertices,
  geoSignature,
  listNodeAnchors,
  MAX_CLEAR_OF_ITERATIONS,
  MAX_CUTTER_DEPTH,
  MAX_CUTTER_WORK_VERTICES,
  normalizeGeoDescriptor,
  resolveNodeAnchor,
  resolveNodeOrientedSize,
  resolveNodeWorldBounds,
  SCENE_V2_CAPABILITIES,
  SOLVED_TOLERANCE,
  solveSceneV2Constraints,
  v2ModulesNeeded,
  validateGeoDescriptor,
  validateSceneV2,
  validateV2OperationFields,
} from '../packages/scene-v2/index.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function approxEqual(actual, expected, tolerance = 1e-5, label = '') {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label ? `${label}: ` : ''}expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

function approxVec3(actual, expected, tolerance = 1e-5, label = '') {
  assert.equal(actual.length, 3);
  for (let axis = 0; axis < 3; axis++) {
    approxEqual(actual[axis], expected[axis], tolerance, `${label}[${axis}]`);
  }
}

function makeSlopedPlatformGeometry(width = 2, depth = 2, slopeY = 0.5) {
  // Quad in XZ whose +X edge rises to +slopeY and -X edge sits at y = 0.
  const halfW = width / 2;
  const halfD = depth / 2;
  const positions = Float32Array.from([
    -halfW, 0, -halfD,
    halfW, slopeY, -halfD,
    halfW, slopeY, halfD,
    -halfW, 0, halfD,
  ]);
  const indices = Uint32Array.from([0, 2, 1, 0, 3, 2]);
  return { positions, indices };
}

test('packages/scene-v2 builds standalone dist/index.mjs, registers solver hook, and keeps pure-CPU import boundary', () => {
  const cleanEnv = { ...process.env, NODE_V8_COVERAGE: '' };
  execFileSync(process.execPath, [join(ROOT, 'packages/scene-v2/scripts/build.mjs')], { cwd: ROOT, env: cleanEnv });

  const childScript = [
    "import assert from 'node:assert/strict';",
    "import * as distModule from './packages/scene-v2/dist/index.mjs';",
    "const recipe = { format: 'crucible.scene', schemaVersion: 2, nodes: [{ id: 'a', geo: { type: 'box', size: [2, 1, 1] }, place: { kind: 'rest_on', to: 'ground' } }] };",
    'const compiled = distModule.compileSceneV2(recipe);',
    'assert.equal(compiled.ok, true);',
    "assert.deepEqual(compiled.neededModules, ['sceneV2', 'relations']);",
    'const geom = distModule.bakeDimensionsIntoGeometry({ positions: Float32Array.from([0.5, 0.5, 0.5]), normals: Float32Array.from([1, 0, 0]) }, [2, 1, 1]);',
    'assert.equal(geom.positions[0], 1);',
  ].join('\n');
  execFileSync(process.execPath, ['--input-type=module', '-e', childScript], { cwd: ROOT, env: cleanEnv });

  assert.equal(requireV2ConstraintSolver(), solveSceneV2Constraints);

  const forbiddenImports = [
    /renderer\.js$/,
    /agent-scene\.js$/,
    /agent-scene-modules\.js$/,
    /glaze-webgpu\.js$/,
    /mesh-boolean\.js$/,
    /curve-sweep\.js$/,
    /mesh-instances\.js$/,
    /webgl/i,
  ];
  const forbiddenGlobals = /\b(window|document|HTMLCanvasElement|OffscreenCanvas|WebGL2RenderingContext|WebGLRenderingContext)\b/;
  const importPattern = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const visited = new Set();
  const queue = [resolve(ROOT, 'packages/scene-v2/index.mjs')];

  while (queue.length > 0) {
    const filePath = queue.pop();
    if (visited.has(filePath)) {
      continue;
    }
    visited.add(filePath);
    const source = readFileSync(filePath, 'utf8');
    assert.equal(forbiddenGlobals.test(source), false, `${filePath} references a forbidden browser global`);
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1];
      assert.equal(specifier === 'three' || specifier.startsWith('three/'), false, `${filePath} must not import three`);
      if (!specifier.startsWith('.')) {
        continue;
      }
      const resolved = resolve(dirname(filePath), specifier);
      for (const pattern of forbiddenImports) {
        assert.equal(pattern.test(resolved), false, `${filePath} imports forbidden module ${specifier}`);
      }
      queue.push(resolved);
    }
  }
  assert.ok(visited.size >= 8, 'walked transitive import closure of packages/scene-v2');
});

test('SCENE_V2_CAPABILITIES and CONSTRAINTS_V2_CAPABILITIES expose plain data topic summaries', () => {
  assert.equal(SCENE_V2_CAPABILITIES.format, 'crucible.scene');
  assert.equal(SCENE_V2_CAPABILITIES.schemaVersion, 2);
  assert.equal(SCENE_V2_CAPABILITIES.limits.maxNodes, 4096);
  assert.equal(SCENE_V2_CAPABILITIES.limits.maxCutterDepth, 4);
  assert.ok(SCENE_V2_CAPABILITIES.geoTypes.capsule);
  assert.ok(SCENE_V2_CAPABILITIES.geoTypes.csg);
  assert.ok(CONSTRAINTS_V2_CAPABILITIES.kinds.rest_on);
  assert.ok(CONSTRAINTS_V2_CAPABILITIES.kinds.clear_of);
  assert.equal(CONSTRAINTS_V2_CAPABILITIES.semanticAnchors.faces.length, 6);
  assert.equal(CONSTRAINTS_V2_CAPABILITIES.semanticAnchors.edges.length, 12);
  assert.equal(CONSTRAINTS_V2_CAPABILITIES.semanticAnchors.corners.length, 8);
});

test('schema.js validates v2 recipes with DiagnosticBag, lint_ignore, cycle detection, and direct neededModules', () => {
  const validRecipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [
      { id: 'floor', geo: { type: 'plane', width: 8, depth: 8 } },
      {
        id: 'table',
        geo: { type: 'csg', operation: 'difference', base: { type: 'box', size: [1.4, 0.8, 0.8] }, cutter: { type: 'cylinder', radius: 0.1, height: 1 } },
        rotation: [0, 45, 0],
        place: { kind: 'rest_on', to: 'floor' },
      },
      {
        id: 'cable',
        geo: { type: 'sweep', points: [[0, 0, 0], [0.5, 0.5, 0], [1, 0, 0]], twist: 90 },
      },
    ],
  };

  const valid = compileSceneV2(validRecipe);
  assert.equal(valid.ok, true);
  assert.equal(valid.findings.length, 0);
  assert.deepEqual(
    new Set(valid.neededModules),
    new Set(['sceneV2', 'mesh', 'relations', 'modeling']),
  );
  assert.deepEqual(
    new Set(v2ModulesNeeded(validRecipe)),
    new Set(['sceneV2', 'mesh', 'relations', 'modeling']),
  );

  // Multi-error collection + DiagnosticBag bounds + group material ban + geo/geometry mutual exclusion.
  const broken = {
    format: 'crucible.scene',
    schemaVersion: 2,
    geometries: [{ id: 'cube', type: 'box', size: 1 }],
    materials: [{ id: 'wood' }],
    nodes: [
      { id: 'bad-both', geo: { type: 'box' }, geometry: 'cube', material: 'missing-mat', parent: 'missing-parent' },
      { id: 'bad-group', material: 'wood', scale: [0, 1, 1], rotation: [0, 0, 0, 0] },
      { id: 'ignored-bad', geo: { type: 'box' }, rotation: [0, 0, 0, 0], lint_ignore: 'INVALID_PARAM' },
      { id: 'cyc-a', geo: { type: 'box' }, place: { kind: 'attach', to: 'cyc-b' } },
      { id: 'cyc-b', geo: { type: 'box' }, place: { kind: 'align', to: 'cyc-a', axis: 'x' } },
      { id: 'group-root' },
      { id: 'group-child', parent: 'group-root', geo: { type: 'box' }, place: { kind: 'align', to: 'group-root', axis: 'x' } },
    ],
  };

  const capped = validateSceneV2(broken, { maxFindings: 3 });
  assert.equal(capped.ok, false);
  assert.equal(capped.findings.length, 3);
  assert.ok(capped.counts.truncated > 0);
  assert.equal(capped.counts.suppressed, 1);

  const full = compileSceneV2(broken, { maxFindings: 1000 });
  const codes = new Set(full.findings.map(entry => entry.code));
  assert.ok(codes.has('UNKNOWN_REF'));
  assert.ok(codes.has('INVALID_PARAM'));
  assert.ok(codes.has('CYCLIC_CONSTRAINT'));
  assert.equal(full.findings.some(entry => entry.node_id === 'ignored-bad'), false);
  assert.equal(
    full.findings.some(entry => entry.code === 'CYCLIC_CONSTRAINT' && entry.measured?.cycle?.includes('group-root')),
    true,
    'detects ancestor group consumer cycle',
  );

  // Conflicting locked axes within one node's place list.
  const conflictRecipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [
      { id: 'a', geo: { type: 'box' } },
      { id: 'b', geo: { type: 'box' } },
      {
        id: 'c',
        geo: { type: 'box' },
        place: [
          { kind: 'attach', to: 'a' },
          { kind: 'rest_on', to: 'b' },
        ],
      },
    ],
  };
  const conflictResult = compileSceneV2(conflictRecipe);
  assert.equal(conflictResult.ok, false);
  assert.equal(conflictResult.findings.some(entry => entry.code === 'CONFLICTING_CONSTRAINTS'), true);
});

test('validateV2OperationFields validates scene_apply v2 node/geometry fields without scene state', () => {
  assert.equal(
    validateV2OperationFields({
      type: 'add-node',
      node: {
        id: 'lamp',
        geo: { type: 'capsule', radius: 0.2, height: 0.8 },
        rotation: [0, 30, 0],
        place: [{ kind: 'rest_on', to: 'table' }],
      },
    }).ok,
    true,
  );
  assert.equal(
    validateV2OperationFields({
      type: 'set-node',
      id: 'lamp',
      place: [],
    }).ok,
    true,
  );
  const badOp = validateV2OperationFields({
    type: 'add-node',
    node: {
      id: 'bad',
      geo: { type: 'csg', operation: 'difference', base: { type: 'plane' }, cutter: { type: 'box' } },
      rotation: [0, 0, 0, 0],
    },
  });
  assert.equal(badOp.ok, false);
  assert.equal(badOp.findings.length, 2);
});

test('geo.js renames the three.js torus, cone and tapered cylinder fields agents guess to the canonical ones (#4279)', () => {
  assert.deepEqual(normalizeGeoDescriptor({ type: 'torus', radius: 0.3, tube: 0.05 }), normalizeGeoDescriptor({ type: 'torus', radius: 0.3, tubeRadius: 0.05 }));
  assert.deepEqual(normalizeGeoDescriptor({ type: 'cone', radius: 0.4, height: 1 }), normalizeGeoDescriptor({ type: 'cone', radiusBottom: 0.4, height: 1 }));
  assert.deepEqual(normalizeGeoDescriptor({ type: 'cone', radius: 0.4, height: 1, radialSegments: 12 }), normalizeGeoDescriptor({ type: 'cone', radiusBottom: 0.4, height: 1, segments: 12 }));
  assert.deepEqual(normalizeGeoDescriptor({ type: 'cylinder', radiusTop: 0.05, radiusBottom: 0.03, height: 0.1, radialSegments: 24 }), normalizeGeoDescriptor({ type: 'cone', radiusTop: 0.05, radiusBottom: 0.03, height: 0.1, segments: 24 }));
  assert.deepEqual(normalizeGeoDescriptor({ type: 'cylinder', radiusTop: 0.2, radiusBottom: 0.2, height: 0.5, bevel: 0.01 }), normalizeGeoDescriptor({ type: 'cylinder', radius: 0.2, height: 0.5, bevel: 0.01 }));
  assert.deepEqual(normalizeGeoDescriptor({ type: 'cylinder', radiusTop: 0.2, height: 0.5 }), normalizeGeoDescriptor({ type: 'cylinder', radius: 0.2, height: 0.5 }));
  const cup = normalizeGeoDescriptor({ type: 'cylinder', radiusTop: 0.05, radiusBottom: 0.035, height: 0.08, segments: 32 });
  assert.deepEqual(cup, normalizeGeoDescriptor({ type: 'cone', radiusTop: 0.05, radiusBottom: 0.035, height: 0.08, segments: 32 }));
  assert.equal(cup.type, 'cone');

  const doubled = validateGeoDescriptor({ type: 'torus', tube: 0.05, tubeRadius: 0.05 });
  assert.equal(doubled.ok, false);
  assert.match(doubled.error.message, /only tubeRadius/);
  const mixedRadii = validateGeoDescriptor({ type: 'cylinder', radius: 0.2, radiusTop: 0.1 });
  assert.equal(mixedRadii.ok, false);
  assert.match(mixedRadii.error.message, /either radius, or radiusTop and radiusBottom/);
  const bevelledTaper = validateGeoDescriptor({ type: 'cylinder', radiusTop: 0.1, radiusBottom: 0.2, bevel: 0.01 });
  assert.equal(bevelledTaper.ok, false);
  assert.match(bevelledTaper.error.message, /no bevel on a tapered cylinder/);
});

test('sweep handles use finite local coordinates and contribute to the estimated bounds', () => {
  const arch = {
    type: 'sweep',
    radius: 0.125,
    points: [{ position: [0, 0, 0], handleOut: [0, 1, 0] }, { position: [1, 0, 0], handleIn: [1, 1, 0] }],
  };
  const normalized = normalizeGeoDescriptor(arch);
  assert.equal(normalized.kind, 'bezier');
  assert.deepEqual(normalized.points, arch.points);
  assert.notEqual(normalized.points[0].handleOut, arch.points[0].handleOut);
  assert.deepEqual(estimateGeoBounds(arch), { min: [-0.125, -0.125, -0.125], max: [1.125, 1.125, 0.125] });
  const middle = { position: [1, 0, 0], handleIn: [1, 1, 0] };
  const reflected = { ...arch, points: [[0, 0, 0], middle, [2, 0, 0]] };
  assert.equal(estimateGeoBounds(reflected).min[1], -1.125);
  assert.throws(() => normalizeGeoDescriptor({ ...arch, kind: 'poly' }), /handleOut.*bezier/);
  for (const handleIn of [[1, 2], [0, Infinity, 0], [0, 0, 1e45], null]) {
    const points = [arch.points[0], { ...arch.points[1], handleIn }];
    assert.throws(() => normalizeGeoDescriptor({ ...arch, points }), /points\[1\]\.handleIn.*finite/);
  }
});

test('geo.js normalizes meter dimensions, blocks open CSG operands & deep/oversized CSG, bakes normals, and compiles via injected builders', () => {
  const boxFromSize = normalizeGeoDescriptor({ type: 'box', size: [2, 1, 0.5], bevel: 0.05 });
  const boxFromDims = normalizeGeoDescriptor({ type: 'box', width: 2, height: 1, depth: 0.5, bevel: 0.05 });
  assert.equal(geoSignature(boxFromSize), geoSignature(boxFromDims));
  assert.deepEqual(estimateGeoBounds(boxFromSize), { min: [-1, -0.5, -0.25], max: [1, 0.5, 0.25] });

  // Box bevel >= minDim / 2 rejected.
  assert.equal(validateGeoDescriptor({ type: 'box', size: [1, 0.4, 1], bevel: 0.2 }).ok, false);
  // Capsule height < 2*radius rejected.
  assert.equal(validateGeoDescriptor({ type: 'capsule', radius: 0.3, height: 0.5 }).ok, false);
  // CSG open operand rejected.
  for (const openType of ['plane', 'grid', 'circle', 'line']) {
    const baseSpec = openType === 'line' ? { type: 'line', from: [0, 0, 0], to: [0, 1, 0] } : { type: openType };
    const result = validateGeoDescriptor({ type: 'csg', operation: 'union', base: { type: 'box' }, cutter: baseSpec });
    assert.equal(result.ok, false, `open primitive ${openType} must be rejected in CSG`);
  }

  // CSG depth > MAX_CUTTER_DEPTH rejected.
  let nestedCsg = { type: 'box' };
  for (let level = 0; level <= MAX_CUTTER_DEPTH; level++) {
    nestedCsg = { type: 'csg', operation: 'union', base: nestedCsg, cutter: { type: 'box' } };
  }
  assert.equal(validateGeoDescriptor(nestedCsg).ok, false);

  // CSG conservative vertex work cap enforced.
  const heavyCsg = {
    type: 'csg',
    operation: 'difference',
    base: { type: 'sphere', segments: 500, rings: 300 },
    cutter: { type: 'sphere', segments: 500, rings: 300 },
  };
  assert.throws(() => estimateGeoVertices(heavyCsg), new RegExp(String(MAX_CUTTER_WORK_VERTICES)));

  // Non-uniform normal baking: scale [2, 1, 1] maps normal [1, 1, 0] -> normalize([0.5, 1, 0]).
  const baked = bakeDimensionsIntoGeometry(
    {
      positions: Float32Array.from([1, 1, 1]),
      normals: Float32Array.from([Math.SQRT1_2, Math.SQRT1_2, 0]),
    },
    [2, 1, 1],
  );
  approxVec3(Array.from(baked.positions), [2, 1, 1]);
  const expectedNormalLength = Math.hypot(0.5, 1, 0);
  approxVec3(Array.from(baked.normals), [0.5 / expectedNormalLength, 1 / expectedNormalLength, 0]);

  // Real builder integration via dependency injection.
  let recordedSweepTwist = null;
  let recordedCsgOperation = null;
  let recordedArrayCount = null;
  const builders = {
    sizedBox,
    sizedCylinder,
    capsule,
    plane,
    grid,
    sphere,
    cone,
    icoSphere,
    torus,
    circle,
    line: (from, to) => ({ positions: Float32Array.from([...from, ...to]), indices: Uint32Array.from([0, 1, 0]) }),
    sweep: options => {
      recordedSweepTwist = options.twist;
      return { positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: Uint32Array.from([0, 1, 2]) };
    },
    csg: options => {
      recordedCsgOperation = options.operation;
      return options.base;
    },
    array: options => {
      recordedArrayCount = options.count;
      return options.itemGeometry;
    },
  };

  const compiledCapsule = compileGeoDescriptor({ type: 'capsule', radius: 0.25, height: 0.5 }, builders);
  assert.ok(compiledCapsule.positions.length > 0);
  const compiledPlane = compileGeoDescriptor({ type: 'plane', width: 4, depth: 2 }, builders);
  assert.equal(compiledPlane.normals[1], 1);
  compileGeoDescriptor({ type: 'sweep', points: [[0, 0, 0], [1, 0, 0]], twist: 180 }, builders);
  approxEqual(recordedSweepTwist, Math.PI);
  compileGeoDescriptor({ type: 'csg', operation: 'intersect', base: { type: 'box' }, cutter: { type: 'cylinder' } }, builders);
  assert.equal(recordedCsgOperation, 'intersect');
  compileGeoDescriptor({ type: 'array', item: { type: 'box', size: 0.5 }, count: 5 }, builders);
  assert.equal(recordedArrayCount, 5);
});

test('anchors.js resolves center, origin, 6 faces, 12 edges, 8 corners, group subtrees, tag:* regions, and custom anchors', () => {
  const unitBox = sizedBox(2, 4, 6, 0);
  const translatedMatrix = mat4.fromTranslation(mat4.create(), [10, 2, -4]);
  const rotatedMatrix = mat4.fromYRotation(mat4.create(), Math.PI / 2);
  const nodes = [
    {
      id: 'pillar',
      geo: { type: 'box', size: [2, 4, 6] },
      anchors: {
        plug: { position: [1, 0, 0], normal: [1, 0, 0], up: [0, 1, 0] },
      },
    },
    { id: 'group', },
    { id: 'child-a', parent: 'group', geo: { type: 'box' } },
    { id: 'child-b', parent: 'group', geo: { type: 'box' } },
    { id: 'empty-group' },
  ];
  const worldMatrices = new Map([
    ['pillar', translatedMatrix],
    ['group', mat4.create()],
    ['child-a', mat4.fromTranslation(mat4.create(), [-2, 0, 0])],
    ['child-b', mat4.fromTranslation(mat4.create(), [2, 3, 0])],
    ['empty-group', mat4.fromTranslation(mat4.create(), [5, 1, 2])],
  ]);
  const childBox = sizedBox(1, 1, 1, 0);
  const anchorContext = {
    nodes,
    getWorldMatrix: id => worldMatrices.get(id),
    getGeometry: node => (node.id === 'pillar' ? unitBox : childBox),
    readRegion: (geometry, tag) => {
      if (tag === 'bevel.cap') {
        return {
          positions: Float32Array.from([0, 2, 0, 1, 2, 0, 0, 2, 1]),
          normals: Float32Array.from([0, 1, 0, 0, 1, 0, 0, 1, 0]),
          indices: Uint32Array.from([0, 1, 2]),
        };
      }
      throw new Error(`No tag ${tag}`);
    },
  };

  approxVec3(resolveNodeAnchor('pillar', 'origin', anchorContext).point, [10, 2, -4]);
  approxVec3(resolveNodeAnchor('pillar', 'center', anchorContext).point, [10, 2, -4]);
  approxVec3(resolveNodeAnchor('pillar', 'top', anchorContext).point, [10, 4, -4]);
  approxVec3(resolveNodeAnchor('pillar', 'bottom', anchorContext).normal, [0, -1, 0]);
  approxVec3(resolveNodeAnchor('pillar', 'top_front', anchorContext).point, [10, 4, -1]);
  approxVec3(resolveNodeAnchor('pillar', 'top_front', anchorContext).normal, [0, Math.SQRT1_2, Math.SQRT1_2]);
  const corner = resolveNodeAnchor('pillar', 'top_front_right', anchorContext);
  approxVec3(corner.point, [11, 4, -1]);
  approxVec3(corner.normal, [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)]);

  // Dotted tag name + tag subAnchor.
  const tagAnchor = resolveNodeAnchor('pillar', 'tag:bevel.cap', anchorContext);
  approxVec3(tagAnchor.point, [10.5, 4, -3.5]);
  approxVec3(tagAnchor.normal, [0, 1, 0]);
  const tagRight = resolveNodeAnchor('pillar', 'tag:bevel.cap.right', anchorContext);
  approxVec3(tagRight.point, [11, 4, -3.5]);
  assert.throws(() => resolveNodeAnchor('pillar', 'tag:missing', anchorContext), error => error.code === 'UNKNOWN_REF');

  // Custom anchor transformed through rotation matrix.
  worldMatrices.set('pillar', rotatedMatrix);
  const rotatedPlug = resolveNodeAnchor('pillar', 'plug', anchorContext);
  approxVec3(rotatedPlug.point, [0, 0, -1]);
  approxVec3(rotatedPlug.normal, [0, 0, -1]);

  // Group subtree bounds & oriented size.
  const groupTop = resolveNodeAnchor('group', 'top', anchorContext);
  approxVec3(groupTop.point, [0, 3.5, 0]);
  assert.deepEqual(resolveNodeWorldBounds('group', anchorContext), { min: [-2.5, -0.5, -0.5], max: [2.5, 3.5, 0.5] });
  approxVec3(resolveNodeOrientedSize('group', anchorContext), [5, 4, 1]);

  // Empty group supports origin & center, rejects surface anchors.
  approxVec3(resolveNodeAnchor('empty-group', 'origin', anchorContext).point, [5, 1, 2]);
  approxVec3(resolveNodeAnchor('empty-group', 'center', anchorContext).point, [5, 1, 2]);
  assert.throws(() => resolveNodeAnchor('empty-group', 'top', anchorContext), error => error.code === 'INVALID_PARAM');
  assert.ok(listNodeAnchors('pillar', anchorContext).includes('plug'));
});

test('solver.js solves all 6 constraints, BVH raycast rest_on, 180-deg attach fallback, parent-space inverse, conflicts, and idempotency', () => {
  const bvhCache = createSceneBvhCache();
  const geometries = new Map([
    ['box-1', sizedBox(1, 1, 1, 0)],
    ['box-small', sizedBox(0.4, 0.4, 0.4, 0)],
    ['container', sizedBox(4, 2, 4, 0)],
    ['ramp', makeSlopedPlatformGeometry(4, 4, 1.0)],
  ]);

  // 1. rest_on local BVH raycast on sloped ramp + attach with 180-deg antiparallel fallback & roll + align + offset/rotate + keep_inside + clear_of.
  const nodes = [
    { id: 'ramp', geometry: 'ramp', translation: [0, 0, 0] },
    { id: 'crate', geometry: 'box-small', translation: [0.5, 0, 0], place: { kind: 'rest_on', to: 'ramp' } },
    { id: 'target', geometry: 'box-1', translation: [5, 1, 0] },
    {
      id: 'flipped-cap',
      geometry: 'box-small',
      anchors: {
        mount: { position: [0, -0.2, 0], normal: [0, -1, 0] },
      },
      place: { kind: 'attach', to: 'target', from: 'mount', at: 'bottom', offset: 0.1, roll: 90 },
    },
    {
      id: 'bay',
      geometry: 'container',
      translation: [0, 5, 0],
    },
    {
      id: 'blocker-a',
      geometry: 'box-1',
      translation: [0, 5, 0],
    },
    {
      id: 'blocker-b',
      geometry: 'box-1',
      translation: [0.8, 5, 0],
    },
    {
      id: 'rover',
      geometry: 'box-small',
      translation: [0, 5, 0],
      place: [
        { kind: 'align', to: 'bay', axis: 'y', at: 'center' },
        { kind: 'offset', by: [0.1, 0, 0], space: 'world' },
        { kind: 'rotate', by: [0, 45, 0], space: 'local' },
        { kind: 'keep_inside', to: 'bay', margin: 0.1, axes: ['x', 'z'] },
        { kind: 'clear_of', to: ['blocker-a', 'blocker-b'], gap: 0.05, mode: '2d' },
      ],
    },
  ];

  const authoredPoses = new Map(nodes.map(node => [node.id, { translation: [...(node.translation ?? [0, 0, 0])], rotation: [...(node.rotation ?? [0, 0, 0])] }]));
  const solved = solveSceneV2Constraints({ nodes, geometries, bvhCache, authoredPoses });
  assert.equal(solved.ok, true);
  assert.equal(bvhCache.stats().worldBuilds, 0, 'solver must use getLocalMeshIndex, never getWorldBvh');
  assert.equal(bvhCache.stats().partBuilds, 0, 'solver must use getLocalMeshIndex, never getPartBvh');
  assert.ok(bvhCache.stats().localIndexBuilds >= 1);

  const byId = new Map(solved.nodes.map(node => [node.id, node]));

  // Ramp slope y(x) = 0.5 + 0.25*x; crate x in [0.3, 0.7] -> highest 0.85 footprint sample at x = 0.64 has y = 0.66 -> crate center at 0.66 + 0.2 = 0.86.
  approxEqual(byId.get('crate').translation[1], 0.86, 1e-4, '5-ray local BVH rest_on max hit Y');

  // Antiparallel 180-deg attach: target.bottom is [5, 0.5, 0] normal [0, -1, 0], offset 0.1 -> mount lands at [5, 0.4, 0], flipped 180 deg so mount points +Y, rover center at y = 0.4 - 0.2 = 0.2.
  const flippedCap = byId.get('flipped-cap');
  approxVec3(flippedCap.translation, [5, 0.2, 0], 1e-4);
  const rotatedMountNormal = vec3.transformQuat(vec3.create(), [0, -1, 0], flippedCap.rotation);
  approxVec3(Array.from(rotatedMountNormal), [0, 1, 0], 1e-5, '180-deg antiparallel attach flips normal');

  // Rover cleared blocker-a & blocker-b and stayed inside bay.
  const rover = byId.get('rover');
  approxEqual(rover.translation[1], 5, 1e-5);
  assert.ok(Math.abs(rover.translation[0]) <= 1.7 && Math.abs(rover.translation[2]) <= 1.7);
  const sepA = Math.max(Math.abs(rover.translation[0] - 0) - 0.7, Math.abs(rover.translation[2] - 0) - 0.7);
  const sepB = Math.max(Math.abs(rover.translation[0] - 0.8) - 0.7, Math.abs(rover.translation[2] - 0) - 0.7);
  assert.ok(sepA >= 0.05 - 1e-4 && sepB >= 0.05 - 1e-4, 'rover cleared both obstacles');

  // Idempotency: re-solving with authoredPoses produces byte-identical transforms.
  const resolvedAgain = solveSceneV2Constraints({ nodes: solved.nodes, geometries, bvhCache, authoredPoses });
  assert.equal(resolvedAgain.ok, true);
  assert.deepEqual(resolvedAgain.nodes.map(node => node.translation), solved.nodes.map(node => node.translation));
  assert.deepEqual(resolvedAgain.nodes.map(node => node.rotation), solved.nodes.map(node => node.rotation));

  // Idempotency without authoredPoses when constraints are already satisfied within SOLVED_TOLERANCE.
  const satisfiedOnly = [
    { id: 'floor', geometry: 'box-1', translation: [0, -0.5, 0] },
    { id: 'item', geometry: 'box-1', translation: [0, 0.5 + SOLVED_TOLERANCE * 0.25, 0], place: { kind: 'rest_on', to: 'floor' } },
  ];
  const firstPass = solveSceneV2Constraints({ nodes: satisfiedOnly, geometries, bvhCache });
  assert.equal(firstPass.nodes[1].translation[1], satisfiedOnly[1].translation[1]);
});

test('solver.js handles parent-space inverse transforms, singular parents, anchor-space offset, and CONFLICTING_CONSTRAINTS', () => {
  const geometries = new Map([
    ['box-1', sizedBox(1, 1, 1, 0)],
    ['tiny', sizedBox(0.5, 0.5, 0.5, 0)],
    ['big', sizedBox(3, 3, 3, 0)],
  ]);

  // Parent translated [10, 2, 0], rotated +90 deg around Y, scaled [2, 2, 2].
  // Child wants rest_on ground -> world bottom at y=0 -> world center at y=0.5 (half height 0.5*2 = 1.0 -> center y=1.0).
  const parentScene = solveSceneV2Constraints({
    nodes: [
      { id: 'parent', translation: [10, 2, 0], rotation: [0, 90, 0], scale: [2, 2, 2] },
      { id: 'child', parent: 'parent', geometry: 'box-1', place: { kind: 'rest_on', to: 'ground' } },
      { id: 'anchor-off', geometry: 'box-1', place: { kind: 'offset', by: [0, 0, 0.5], space: 'anchor', anchor: 'top' } },
    ],
    geometries,
  });
  assert.equal(parentScene.ok, true);
  const child = parentScene.nodes.find(node => node.id === 'child');
  // Parent world Y = 2, parent scale Y = 2, child box half-height in world = 1.0 -> world center Y = 1.0 -> local Y = (1 - 2) / 2 = -0.5.
  approxVec3(child.translation, [0, -0.5, 0], 1e-5, 'parent-space inverse translation');
  // top anchor has normal [0, 1, 0] mapped to basis Z -> offset [0, 0, 0.5] moves +0.5 along +Y.
  approxVec3(parentScene.nodes.find(node => node.id === 'anchor-off').translation, [0, 0.5, 0], 1e-5);

  // Zero-scale parent -> INVALID_PARAM.
  const singularParent = solveSceneV2Constraints({
    nodes: [
      { id: 'bad-parent', scale: [1, 0, 1] },
      { id: 'bad-child', parent: 'bad-parent', geometry: 'box-1', place: { kind: 'rest_on', to: 'ground' } },
    ],
    geometries,
  });
  assert.equal(singularParent.ok, false);
  assert.equal(singularParent.findings.some(entry => entry.code === 'INVALID_PARAM'), true);

  // Conflict: source larger than container.
  const tooLarge = solveSceneV2Constraints({
    nodes: [
      { id: 'small-box', geometry: 'tiny' },
      { id: 'huge', geometry: 'big', place: { kind: 'keep_inside', to: 'small-box' } },
    ],
    geometries,
  });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.findings[0].code, 'CONFLICTING_CONSTRAINTS');

  // Conflict: keep_inside requires clamping along axis locked by rest_on.
  const lockedConflict = solveSceneV2Constraints({
    nodes: [
      { id: 'cage', geometry: 'box-1', translation: [0, 5, 0] },
      {
        id: 'part',
        geometry: 'tiny',
        place: [
          { kind: 'rest_on', to: 'ground' },
          { kind: 'keep_inside', to: 'cage', axes: ['y'] },
        ],
      },
    ],
    geometries,
  });
  assert.equal(lockedConflict.ok, false);
  assert.equal(lockedConflict.findings[0].code, 'CONFLICTING_CONSTRAINTS');

  // Conflict: clear_of cannot converge within MAX_CLEAR_OF_ITERATIONS when pinned inside tight cage between opposing obstacles.
  const trappedClearOf = solveSceneV2Constraints({
    nodes: [
      { id: 'cage', geometry: 'box-1', translation: [0, 0, 0] },
      { id: 'wall-left', geometry: 'tiny', translation: [-0.3, 0, 0] },
      { id: 'wall-right', geometry: 'tiny', translation: [0.3, 0, 0] },
      {
        id: 'trapped',
        geometry: 'tiny',
        place: [
          { kind: 'align', to: 'cage', axis: 'z', at: 'center' },
          { kind: 'keep_inside', to: 'cage', axes: ['x', 'z'] },
          { kind: 'clear_of', to: ['wall-left', 'wall-right'], gap: 0.1, mode: '2d' },
        ],
      },
    ],
    geometries,
  });
  assert.equal(trappedClearOf.ok, false);
  assert.equal(trappedClearOf.findings[0].code, 'CONFLICTING_CONSTRAINTS');
  assert.equal(MAX_CLEAR_OF_ITERATIONS, 8);
});

test('Gate 2 regressions: attach roll idempotency, untargeted rest_on order, inline geo anchors, tiny bevel parity, and v1/v2 op validation', () => {
  // 1. attach with roll !== 0 is idempotent across repeated solves without authoredPoses (custom ports & semantic faces).
  const rollGeometries = new Map([
    ['a', sizedBox(1, 1, 1, 0)],
    ['b', sizedBox(0.5, 0.5, 0.5, 0)],
  ]);
  const portRollNodes = [
    { id: 'base', geometry: 'a', anchors: { portA: { position: [0, 0.5, 0], normal: [0, 1, 0] } } },
    {
      id: 'child',
      geometry: 'b',
      anchors: { portB: { position: [0, 0.25, 0], normal: [0, 1, 0] } },
      place: { kind: 'attach', to: 'base', from: 'portB', at: 'portA', roll: 45 },
    },
  ];
  const firstPortSolve = solveSceneV2Constraints({ geometries: rollGeometries, nodes: portRollNodes });
  const secondPortSolve = solveSceneV2Constraints({ geometries: rollGeometries, nodes: firstPortSolve.nodes });
  assert.deepEqual(secondPortSolve.nodes[1].rotation, firstPortSolve.nodes[1].rotation);
  assert.deepEqual(secondPortSolve.nodes[1].translation, firstPortSolve.nodes[1].translation);

  const semanticRollNodes = [
    { id: 'base', geometry: 'a' },
    { id: 'cap', geometry: 'b', place: { kind: 'attach', to: 'base', from: 'bottom', at: 'top', roll: 45 } },
  ];
  const firstSemanticSolve = solveSceneV2Constraints({ geometries: rollGeometries, nodes: semanticRollNodes });
  const secondSemanticSolve = solveSceneV2Constraints({ geometries: rollGeometries, nodes: firstSemanticSolve.nodes });
  assert.deepEqual(secondSemanticSolve.nodes[1].rotation, firstSemanticSolve.nodes[1].rotation);
  assert.deepEqual(secondSemanticSolve.nodes[1].translation, firstSemanticSolve.nodes[1].translation);

  // 2. rest_on with to: undefined defers after other placed nodes regardless of declaration order.
  const orderGeometries = new Map([
    ['table', sizedBox(2, 0.2, 2, 0)],
    ['cup', sizedBox(0.2, 0.2, 0.2, 0)],
    ['lid', sizedBox(0.2, 0.05, 0.2, 0)],
  ]);
  const orderSolved = solveSceneV2Constraints({
    geometries: orderGeometries,
    nodes: [
      { id: 'cup', geometry: 'cup', translation: [0, 5, 0], place: { kind: 'rest_on' } },
      { id: 'lid', geometry: 'lid', place: { kind: 'attach', to: 'cup', from: 'bottom', at: 'top' } },
      { id: 'table', geometry: 'table', translation: [0, 0, 0], place: { kind: 'align', to: 2, axis: 'y', at: 'min' } },
    ],
  });
  assert.equal(orderSolved.ok, true);
  approxEqual(orderSolved.nodes.find(node => node.id === 'cup').translation[1], 2.3, 1e-4);
  approxEqual(orderSolved.nodes.find(node => node.id === 'lid').translation[1], 2.425, 1e-4);

  // 3. anchors.js resolves inline node.geo from context.geometries without context.getGeometry.
  const inlineGeoMap = new Map([['inlineBox', sizedBox(2, 1, 1, 0)]]);
  const inlineTop = resolveNodeAnchor('inlineBox', 'top', {
    nodes: [{ id: 'inlineBox', geo: { type: 'box', size: [2, 1, 1] } }],
    geometries: inlineGeoMap,
    getWorldMatrix: () => mat4.create(),
  });
  approxVec3(inlineTop.point, [0, 0.5, 0]);

  // 4. geo.js tiny-bevel validation matches sizedBox / sizedCylinder precision floors.
  assert.equal(validateGeoDescriptor({ type: 'box', width: 1e6, height: 1, depth: 1, bevel: 1e-12 }).ok, false);
  assert.throws(() => sizedBox(1e6, 1, 1, 1e-12));
  assert.equal(validateGeoDescriptor({ type: 'cylinder', radius: 0.5, height: 1, bevel: 1e-46 }).ok, false);
  assert.throws(() => sizedCylinder(0.5, 1, 64, 1e-46));

  // 5. validateV2OperationFields skips v2 meter bounds for shared v1 add-geometry unless v2 fields are present, and allows null clearing on set-node.
  assert.equal(
    validateV2OperationFields({ type: 'add-geometry', geometry: { id: 'ring', type: 'torus', tubeRadius: 0.8 } }, { schemaVersion: 1 }).ok,
    true,
  );
  assert.equal(
    validateV2OperationFields({ type: 'add-geometry', geometry: { id: 'ring', type: 'torus', tubeRadius: 0.8 } }, { schemaVersion: 2 }).ok,
    false,
  );
  assert.equal(
    validateV2OperationFields({ type: 'add-geometry', geometry: { id: 'badCap', type: 'capsule', radius: 0.3, height: 0.4 } }, { schemaVersion: 1 }).ok,
    false,
  );
  assert.equal(
    validateV2OperationFields({ type: 'set-node', id: 'n1', geo: null, geometry: null, anchors: null, lint_ignore: null, place: null }).ok,
    true,
  );
  assert.equal(
    validateV2OperationFields({ type: 'add-node', node: { id: 'n2', geo: null } }).ok,
    false,
  );
});

test('validateSceneV2 refuses the game field the way the recipe compiler does', () => {
  const recipe = { format: 'crucible.scene', schemaVersion: 2, nodes: [{ id: 'box', geo: { type: 'box' } }], game: { mode: 'play' } };
  const result = validateSceneV2(recipe);
  assert.equal(result.ok, false);
  assert.ok(result.findings.some(entry => entry.path === 'game' && /Unknown top-level recipe field "game"/.test(entry.message)));
});
