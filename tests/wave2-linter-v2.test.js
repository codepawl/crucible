import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { box } from '../src/geometry.js';
import { plane, sizedBox } from '../src/geometry-v2.js';
import { compileScene, lintScene, LINTER_RULES, runSceneGate } from '../packages/linter/index.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const IDENTITY_MATRIX = Float32Array.from([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

function translationMatrix(x, y, z) {
  return Float32Array.from([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, y, z, 1,
  ]);
}

function flipTriangles(geometry) {
  const flipped = new Uint32Array(geometry.indices.length);
  for (let offset = 0; offset < geometry.indices.length; offset += 3) {
    flipped[offset] = geometry.indices[offset];
    flipped[offset + 1] = geometry.indices[offset + 2];
    flipped[offset + 2] = geometry.indices[offset + 1];
  }
  return { ...geometry, indices: flipped };
}

function nonManifoldGeometry() {
  const positions = Float32Array.from([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
    0, 0, 1,
    0, -1, 0,
  ]);
  const indices = Uint32Array.from([
    0, 1, 2,
    0, 1, 3,
    0, 1, 4,
  ]);
  return { positions, indices };
}

function selfIntersectingClosedMesh() {
  const corners = [
    [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
    [0, 0, 1], [1, 0, 1], [0.5, 0.5, -1], [0, 1, 1],
  ];
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 6, 2, 3, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ];
  return { positions: Float32Array.from(corners.flat()), indices: Uint32Array.from(indices) };
}

test('LINTER_RULES includes CONFLICTING_CONSTRAINTS with compiler error priority 92', () => {
  assert.deepEqual(LINTER_RULES.CONFLICTING_CONSTRAINTS, {
    stage: 'compiler',
    severity: 'error',
    priority: 92,
    defaultEnabled: true,
  });
});

test('compileScene validates v2 recipes for UNKNOWN_REF, CYCLIC_CONSTRAINT, CONFLICTING_CONSTRAINTS, INVALID_PARAM, and topology', () => {
  const brokenV2Recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    materials: [{ id: 'matte', color: [0.6, 0.6, 0.6] }],
    nodes: [
      { id: 'bad-ref', geo: { type: 'box', size: [1, 1, 1] }, material: 'missing-mat', parent: 'missing-parent' },
      { id: 'bad-param', geo: { type: 'box', size: [-1, 1, 1] }, rotation: [0, 0, 0, 0] },
      {
        id: 'cycle-a',
        geo: { type: 'box', size: 1 },
        place: { kind: 'rest_on', to: 'cycle-b' },
      },
      {
        id: 'cycle-b',
        geo: { type: 'box', size: 1 },
        place: { kind: 'rest_on', to: 'cycle-a' },
      },
      {
        id: 'conflict-node',
        geo: { type: 'box', size: 1 },
        place: [
          { kind: 'rest_on', to: 'ground' },
          { kind: 'align', to: 0, axis: 'y' },
        ],
      },
    ],
  };

  const result = compileScene({ recipe: brokenV2Recipe }, { maxFindings: 20 });
  assert.equal(result.ok, false);
  const codes = new Set(result.findings.map(entry => entry.code));
  assert.ok(codes.has('UNKNOWN_REF'));
  assert.ok(codes.has('CYCLIC_CONSTRAINT'));
  assert.ok(codes.has('CONFLICTING_CONSTRAINTS'));
  assert.ok(codes.has('INVALID_PARAM'));

  const conflictDisabled = compileScene(
    {
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 2,
        nodes: [
          {
            id: 'conflict-only',
            geo: { type: 'box', size: 1 },
            place: [
              { kind: 'rest_on', to: 'ground' },
              { kind: 'align', to: 0, axis: 'y' },
            ],
          },
        ],
      },
    },
    { rules: { conflictingConstraints: false } },
  );
  assert.equal(conflictDisabled.ok, true);
  assert.equal(conflictDisabled.findings.length, 0);

  const emptyPart = { name: 'cut-empty', geometry: { positions: new Float32Array(0), indices: new Uint32Array(0) }, matrix: IDENTITY_MATRIX };
  const nonManifoldPart = { name: 'fin-mesh', geometry: nonManifoldGeometry(), matrix: IDENTITY_MATRIX };
  const invertedPart = { name: 'inside-out', geometry: flipTriangles(box(0)), matrix: IDENTITY_MATRIX };
  const openPlanePart = { name: 'floor-plane', geometry: plane(6, 6), matrix: IDENTITY_MATRIX };

  const topologyResult = compileScene(
    {
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 2,
        nodes: [
          { id: 'cut-empty', geo: { type: 'box', size: 1 } },
          { id: 'fin-mesh', geo: { type: 'mesh', positions: [0, 0, 0], indices: [0, 0, 0] } },
          { id: 'inside-out', geo: { type: 'box', size: 1 } },
          { id: 'floor-plane', geo: { type: 'plane', width: 6, depth: 6 } },
        ],
      },
      parts: [emptyPart, nonManifoldPart, invertedPart, openPlanePart],
    },
    { maxFindings: 10 },
  );
  assert.equal(topologyResult.ok, false);
  const byNode = new Map(topologyResult.findings.map(entry => [entry.node_id, entry.code]));
  assert.equal(byNode.get('cut-empty'), 'EMPTY_CSG_RESULT');
  assert.equal(byNode.get('fin-mesh'), 'NON_MANIFOLD');
  assert.equal(byNode.get('inside-out'), 'INVERTED_NORMALS');
  assert.equal(byNode.has('floor-plane'), false, 'open v2 plane surface must not trigger NON_MANIFOLD');

  const crossingPart = { name: 'twisted', geometry: selfIntersectingClosedMesh(), matrix: IDENTITY_MATRIX };
  const crossingRecipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [{ id: 'twisted', geo: { type: 'box', size: 1 } }],
  };
  const selfOff = compileScene({ recipe: crossingRecipe, parts: [crossingPart] });
  assert.equal(selfOff.findings.some(entry => entry.code === 'SELF_INTERSECTION'), false);
  const selfOn = compileScene({ recipe: crossingRecipe, parts: [crossingPart] }, { rules: { selfIntersection: true } });
  assert.equal(selfOn.findings.some(entry => entry.code === 'SELF_INTERSECTION'), true);
});

test('lintScene detects PENETRATION and FLOATING on v2 recipes and honors node.geo.type exemptions', () => {
  const v2Recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [
      { id: 'ground-plane', geo: { type: 'plane', width: 20, depth: 20 }, translation: [0, 0, 0] },
      { id: 'pillar', geo: { type: 'box', size: [1, 1, 1] }, translation: [0, 0.5, 0] },
      { id: 'beam', geo: { type: 'box', size: [1, 1, 1] }, translation: [0.4, 0.5, 0] },
      { id: 'floater', geo: { type: 'box', size: [0.5, 0.5, 0.5] }, translation: [3, 1.5, 0] },
      { id: 'cloud-puff', geo: { type: 'cloud', radius: 1 }, translation: [0, 4, 0] },
      { id: 'distant-terrain', geo: { type: 'terrain', width: 1200, depth: 1200 }, translation: [0, -0.05, 0] },
    ],
  };

  const parts = [
    { name: 'ground-plane', geometry: plane(20, 20), matrix: translationMatrix(0, 0, 0) },
    { name: 'pillar', geometry: sizedBox(1, 1, 1), matrix: translationMatrix(0, 0.5, 0) },
    { name: 'beam', geometry: sizedBox(1, 1, 1), matrix: translationMatrix(0.4, 0.5, 0) },
    { name: 'floater', geometry: sizedBox(0.5, 0.5, 0.5), matrix: translationMatrix(3, 1.5, 0) },
    { name: 'cloud-puff', geometry: sizedBox(1, 1, 1), matrix: translationMatrix(0, 4, 0) },
    { name: 'distant-terrain', geometry: plane(1200, 1200), matrix: translationMatrix(0, -0.05, 0) },
  ];

  const report = lintScene({ recipe: v2Recipe, parts, revision: 1 }, { maxFindings: 20 });
  const codes = new Set(report.findings.map(entry => entry.code));
  assert.ok(codes.has('PENETRATION'));
  assert.ok(codes.has('FLOATING'));
  assert.equal(
    report.findings.some(entry => entry.node_id === 'ground-plane' && entry.code === 'SCALE_ANOMALY'),
    false,
    'v2 node.geo.type === "plane" is exempt from planar SCALE_ANOMALY',
  );
  assert.equal(
    report.findings.some(entry => entry.node_id === 'cloud-puff' && (entry.code === 'FLOATING' || entry.code === 'PENETRATION')),
    false,
    'v2 node.geo.type === "cloud" is exempt from FLOATING and PENETRATION',
  );
  assert.equal(
    report.findings.some(entry => entry.node_id === 'distant-terrain' && entry.code === 'SCALE_ANOMALY'),
    false,
    'v2 node.geo.type === "terrain" is exempt from maxSolidExtentMeters SCALE_ANOMALY',
  );
  assert.equal(
    report.findings.some(entry => (entry.node_id === 'distant-terrain' || entry.peer_node_id === 'distant-terrain') && entry.code === 'PENETRATION'),
    false,
    'v2 node.geo.type === "terrain" is exempt from PENETRATION',
  );

  // Planar exemption via node.geo.type === 'plane' even when geometry buffer has tiny non-zero thickness.
  const slightlyThickPlaneRecipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [{ id: 'sheet', geo: { type: 'plane', width: 2, depth: 2 }, translation: [0, 0, 0] }],
  };
  const slightlyThickPlaneParts = [
    { name: 'sheet', geometry: sizedBox(2, 0.00002, 2), matrix: translationMatrix(0, 0, 0) },
  ];
  const planeScaleReport = lintScene(
    { recipe: slightlyThickPlaneRecipe, parts: slightlyThickPlaneParts, revision: 2 },
    { rules: { floating: false, penetration: false } },
  );
  assert.equal(
    planeScaleReport.findings.some(entry => entry.node_id === 'sheet' && entry.code === 'SCALE_ANOMALY'),
    false,
    'node.geo.type === "plane" skips solid collapsed-thickness SCALE_ANOMALY',
  );
});

test('runSceneGate ranks v2 compiler errors above warnings and honors node-level lint_ignore', () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [
      { id: 'floor', geo: { type: 'plane', width: 10, depth: 10 }, translation: [0, 0, 0] },
      {
        id: 'ignored-floater',
        geo: { type: 'box', size: [0.5, 0.5, 0.5] },
        translation: [2, 2, 0],
        lint_ignore: 'FLOATING',
      },
      {
        id: 'ignored-conflict',
        geo: { type: 'box', size: [1, 1, 1] },
        translation: [0, 0.5, 0],
        place: [
          { kind: 'rest_on', to: 'ground' },
          { kind: 'align', to: 0, axis: 'y' },
        ],
        lint_ignore: 'CONFLICTING_CONSTRAINTS',
      },
      {
        id: 'active-conflict',
        geo: { type: 'box', size: [1, 1, 1] },
        translation: [-2, 0.5, 0],
        place: [
          { kind: 'rest_on', to: 'ground' },
          { kind: 'align', to: 0, axis: 'y' },
        ],
      },
      {
        id: 'active-floater',
        geo: { type: 'box', size: [0.5, 0.5, 0.5] },
        translation: [0, 2, 2],
      },
    ],
  };

  const parts = [
    { name: 'floor', geometry: plane(10, 10), matrix: translationMatrix(0, 0, 0) },
    { name: 'ignored-floater', geometry: sizedBox(0.5, 0.5, 0.5), matrix: translationMatrix(2, 2, 0) },
    { name: 'ignored-conflict', geometry: sizedBox(1, 1, 1), matrix: translationMatrix(0, 0.5, 0) },
    { name: 'active-conflict', geometry: sizedBox(1, 1, 1), matrix: translationMatrix(-2, 0.5, 0) },
    { name: 'active-floater', geometry: sizedBox(0.5, 0.5, 0.5), matrix: translationMatrix(0, 2, 2) },
  ];

  const gate = runSceneGate({ recipe, parts, revision: 1 }, { maxFindings: 5 });
  assert.equal(gate.ok, false);
  assert.equal(gate.findings[0].severity, 'error');
  assert.equal(gate.findings[0].code, 'CONFLICTING_CONSTRAINTS');
  assert.equal(gate.findings[0].node_id, 'active-conflict');
  assert.ok(gate.findings.some(entry => entry.code === 'FLOATING' && entry.node_id === 'active-floater'));
  assert.equal(gate.findings.some(entry => entry.node_id === 'ignored-floater'), false);
  assert.equal(gate.findings.some(entry => entry.node_id === 'ignored-conflict'), false);
  assert.equal(gate.counts.suppressed, 2);
});

test('packages/linter builds standalone dist/index.mjs and runs v2 recipes cleanly', () => {
  const cleanEnv = { ...process.env, NODE_V8_COVERAGE: '' };
  execFileSync(process.execPath, [join(ROOT, 'packages/linter/scripts/build.mjs')], { cwd: ROOT, env: cleanEnv });

  const v2Recipe = {
    format: 'crucible.scene',
    schemaVersion: 2,
    nodes: [
      { id: 'floor', geo: { type: 'plane', width: 8, depth: 8 }, translation: [0, 0, 0] },
      {
        id: 'floater',
        geo: { type: 'box', size: [1, 1, 1] },
        translation: [0, 2, 0],
        place: [
          { kind: 'rest_on', to: 'ground' },
          { kind: 'align', to: 0, axis: 'y' },
        ],
      },
    ],
  };

  const childScript = [
    "import assert from 'node:assert/strict';",
    "import { plane, sizedBox } from './src/geometry-v2.js';",
    "import * as distModule from './packages/linter/dist/index.mjs';",
    `const recipe = ${JSON.stringify(v2Recipe)};`,
    'const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);',
    'const floatingMatrix = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 2, 0, 1]);',
    'const parts = [',
    "  { name: 'floor', geometry: plane(8, 8), matrix: identity },",
    "  { name: 'floater', geometry: sizedBox(1, 1, 1), matrix: floatingMatrix },",
    '];',
    'const gate = distModule.runSceneGate({ recipe, parts, revision: 0 });',
    "assert.equal(gate.ok, false);",
    "assert.equal(gate.findings[0].code, 'CONFLICTING_CONSTRAINTS');",
    "assert.ok(gate.findings.some(entry => entry.code === 'FLOATING' && entry.node_id === 'floater'));",
  ].join('\n');

  execFileSync(process.execPath, ['--input-type=module', '-e', childScript], { cwd: ROOT, env: cleanEnv });
});

test('FLOATING skips parts with nothing below them when environment.ground is false, and still flags a part hovering over another (#4381)', () => {
  const nodes = [
    { id: 'prism-low', geo: { type: 'box', size: [1, 1, 1] }, translation: [0, 0.5, 0] },
    { id: 'prism-high', geo: { type: 'box', size: [1, 1, 1] }, translation: [4, 3, 0] },
    { id: 'hover', geo: { type: 'box', size: [0.5, 0.5, 0.5] }, translation: [0, 2, 0] },
  ];
  const parts = [
    { name: 'prism-low', geometry: sizedBox(1, 1, 1), matrix: translationMatrix(0, 0.5, 0) },
    { name: 'prism-high', geometry: sizedBox(1, 1, 1), matrix: translationMatrix(4, 3, 0) },
    { name: 'hover', geometry: sizedBox(0.5, 0.5, 0.5), matrix: translationMatrix(0, 2, 0) },
  ];
  const floatingNodes = environment => lintScene({ recipe: { format: 'crucible.scene', schemaVersion: 2, environment, nodes }, parts, revision: 1 }, { maxFindings: 20 })
    .findings.filter(entry => entry.code === 'FLOATING').map(entry => entry.node_id).sort();
  assert.deepEqual(floatingNodes({}), ['hover', 'prism-high']);
  assert.deepEqual(floatingNodes({ ground: false }), ['hover']);
});
