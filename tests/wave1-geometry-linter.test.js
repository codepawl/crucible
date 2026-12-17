import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { box, grid } from '../src/geometry.js';
import { createAgentScene, loadAllAgentSceneModules, loadMeshBooleans, loadPhysicsEngine } from '../src/agent-scene.js';
import { compileScene, createSceneBvhCache, lintScene, runSceneGate } from '../packages/linter/index.mjs';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { sampleRecipe } from '../scripts/measure-tool-cost.mjs';
import { runInspectCommand } from '../bin/crucible-inspect.mjs';
import { collectSuiteRecipes, gradeRecipeWithLinter, gradeSuiteBaseline, summarizeRunMetrics } from '../bench/agent-modeling/linter-grade.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const IDENTITY_MATRIX = Float32Array.from([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

function makeBoxRecipe(nodes) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'matte', color: [0.6, 0.6, 0.6] }],
    nodes: nodes.map(node => ({ geometry: 'cube', material: 'matte', ...node })),
  };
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
  // Three triangles sharing edge (0, 1).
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

test('Compiler gate catches UNKNOWN_REF, CYCLIC_CONSTRAINT, INVALID_PARAM, EMPTY_CSG_RESULT, NON_MANIFOLD, INVERTED_NORMALS, and opt-in SELF_INTERSECTION', () => {
  const brokenRecipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'matte', color: [0.5, 0.5, 0.5] }],
    nodes: [
      { id: 'bad-ref', geometry: 'missing-geo', material: 'missing-mat', parent: 'ghost-parent' },
      { id: 'bad-param', geometry: 'cube', material: 'matte', translation: [NaN, 0, 0], scale: [0, 1, 1], rotation: [0, 0, 0, 0] },
      {
        id: 'cycle-a',
        geometry: 'cube',
        material: 'matte',
        relations: [
          { kind: 'attach', to: 'cycle-b', side: '+x' },
          { kind: 'align', to: 'cycle-b', axis: 'x', at: 'min' },
        ],
      },
      { id: 'cycle-b', geometry: 'cube', material: 'matte', relations: [{ kind: 'attach', to: 'cycle-a', side: '+x' }] },
    ],
  };

  const recipeResult = compileScene({ recipe: brokenRecipe }, { maxFindings: 20 });
  assert.equal(recipeResult.ok, false);
  const codes = new Set(recipeResult.findings.map(entry => entry.code));
  assert.ok(codes.has('UNKNOWN_REF'));
  assert.ok(codes.has('CYCLIC_CONSTRAINT'));
  assert.ok(codes.has('INVALID_PARAM'));

  const emptyPart = { name: 'cut-empty', geometry: { positions: new Float32Array(0), indices: new Uint32Array(0) }, matrix: IDENTITY_MATRIX };
  const nonManifoldPart = { name: 'fin-mesh', geometry: nonManifoldGeometry(), matrix: IDENTITY_MATRIX };
  const invertedPart = { name: 'inside-out', geometry: flipTriangles(box(0)), matrix: IDENTITY_MATRIX };
  const validOpenPlane = { name: 'ground-plane', geometry: grid(4), matrix: IDENTITY_MATRIX };

  const topologyResult = compileScene(
    {
      recipe: {
        format: 'crucible.scene',
        schemaVersion: 1,
        geometries: [{ id: 'plane', type: 'grid' }],
        materials: [],
        nodes: [{ id: 'ground-plane', geometry: 'plane' }],
      },
      parts: [emptyPart, nonManifoldPart, invertedPart, validOpenPlane],
    },
    { maxFindings: 10 },
  );
  assert.equal(topologyResult.ok, false);
  const byNode = new Map(topologyResult.findings.map(entry => [entry.node_id, entry.code]));
  assert.equal(byNode.get('cut-empty'), 'EMPTY_CSG_RESULT');
  assert.equal(byNode.get('fin-mesh'), 'NON_MANIFOLD');
  assert.equal(byNode.get('inside-out'), 'INVERTED_NORMALS');
  assert.equal(byNode.has('ground-plane'), false, 'open plane surface must never trigger NON_MANIFOLD');

  const crossingPart = { name: 'twisted', geometry: selfIntersectingClosedMesh(), matrix: IDENTITY_MATRIX };
  const defaultSelfCheck = compileScene({ parts: [crossingPart] });
  assert.equal(defaultSelfCheck.findings.some(entry => entry.code === 'SELF_INTERSECTION'), false, 'SELF_INTERSECTION is opt-in');
  const optInSelfCheck = compileScene({ parts: [crossingPart] }, { rules: { selfIntersection: true } });
  assert.equal(optInSelfCheck.findings.some(entry => entry.code === 'SELF_INTERSECTION'), true, 'opt-in SELF_INTERSECTION fires on self-crossing solid');
});

test('Geometry Linter catches PENETRATION, FLOATING, OUT_OF_BOUNDS, POLY_BUDGET, SCALE_ANOMALY, and opt-in UNSTABLE_COM without false positives', () => {
  const bvhCache = createSceneBvhCache();
  const scene = createAgentScene(makeBoxRecipe([
    { id: 'floor', translation: [0, -0.05, 0], scale: [10, 0.1, 10] },
    { id: 'pillar', translation: [0, 0.5, 0], scale: [1, 1, 1] },
    { id: 'beam', translation: [0.4, 0.5, 0], scale: [1, 1, 1] },
    { id: 'floater', translation: [3, 1.5, 0], scale: [0.5, 0.5, 0.5] },
    { id: 'tiny', translation: [-3, 0.0002, 0], scale: [0.0004, 0.0004, 0.0004] },
    { id: 'slab-ok', translation: [-2, 0.01, 2], scale: [4, 0.02, 4] },
  ]), {}, { bvhCache });

  const report = lintScene(
    { recipe: scene.exportRecipe(), parts: scene.parts, revision: scene.revision, bvhCache: scene.bvhCache },
    {
      maxFindings: 20,
      maxNodeTriangles: 10,
      sceneBounds: { min: [-6, -1, -6], max: [2, 5, 6] },
    },
  );
  const codes = new Set(report.findings.map(entry => entry.code));
  assert.ok(codes.has('PENETRATION'));
  assert.ok(codes.has('FLOATING'));
  assert.ok(codes.has('OUT_OF_BOUNDS'));
  assert.ok(codes.has('POLY_BUDGET'));
  assert.ok(codes.has('SCALE_ANOMALY'));
  assert.equal(report.findings.some(entry => entry.node_id === 'slab-ok' && entry.code === 'SCALE_ANOMALY'), false, 'normal thin floor slab does not trigger SCALE_ANOMALY');

  const penetration = report.findings.find(entry => entry.code === 'PENETRATION');
  assert.ok(penetration.measured.depth_m > 0.5);
  assert.ok(Array.isArray(penetration.measured.axis));

  const floating = report.findings.find(entry => entry.code === 'FLOATING' && entry.node_id === 'floater');
  assert.ok(Math.abs(floating.measured.gap_m - 1.25) < 0.02);

  // Opt-in UNSTABLE_COM: cantilevered block resting mostly past the edge of a pedestal.
  const unstableScene = createAgentScene(makeBoxRecipe([
    { id: 'base', translation: [0, 0.5, 0], scale: [1, 1, 1] },
    { id: 'cantilever', translation: [0.85, 1.25, 0], scale: [1, 0.5, 0.5] },
  ]));
  const comOff = lintScene({ recipe: unstableScene.exportRecipe(), parts: unstableScene.parts, revision: unstableScene.revision });
  assert.equal(comOff.findings.some(entry => entry.code === 'UNSTABLE_COM'), false, 'UNSTABLE_COM stays off by default');
  const comOn = lintScene(
    { recipe: unstableScene.exportRecipe(), parts: unstableScene.parts, revision: unstableScene.revision },
    { rules: { unstableCom: true } },
  );
  const comFinding = comOn.findings.find(entry => entry.code === 'UNSTABLE_COM');
  assert.ok(comFinding, 'opt-in UNSTABLE_COM flags cantilevered block');
  assert.equal(comFinding.node_id, 'cantilever');
  assert.ok(comFinding.measured.overhang_m > 0.2);
});

test('runSceneGate ranks errors above warnings, caps at Top-5, and honors node-level lint_ignore', () => {
  const recipe = makeBoxRecipe([
    { id: 'floor', translation: [0, -0.05, 0], scale: [10, 0.1, 10] },
    { id: 'ignored-floater', translation: [2, 2, 0], scale: [0.5, 0.5, 0.5], properties: { lint_ignore: 'FLOATING' } },
    { id: 'floater-1', translation: [0, 2, 0], scale: [0.5, 0.5, 0.5] },
    { id: 'floater-2', translation: [-2, 2, 0], scale: [0.5, 0.5, 0.5] },
    { id: 'floater-3', translation: [0, 2, 2], scale: [0.5, 0.5, 0.5] },
    { id: 'floater-4', translation: [0, 2, -2], scale: [0.5, 0.5, 0.5] },
    { id: 'floater-5', translation: [-2, 2, -2], scale: [0.5, 0.5, 0.5] },
  ]);
  const scene = createAgentScene(recipe);
  const partsWithFault = [...scene.parts, { name: 'bad-fin', geometry: nonManifoldGeometry(), matrix: IDENTITY_MATRIX }];
  const gate = runSceneGate({ recipe: scene.exportRecipe(), parts: partsWithFault, revision: scene.revision }, { maxFindings: 5 });

  assert.equal(gate.ok, false);
  assert.equal(gate.findings.length, 5);
  assert.equal(gate.findings[0].severity, 'error');
  assert.equal(gate.findings[0].code, 'NON_MANIFOLD');
  assert.equal(gate.counts.suppressed, 1);
  assert.ok(gate.counts.truncated >= 1);

  // Symmetric PENETRATION suppression when lint_ignore is declared on the second node in recipe order.
  const nestedRecipe = makeBoxRecipe([
    { id: 'base-block', translation: [0, 0.5, 0], scale: [1, 1, 1] },
    { id: 'nested-cap', translation: [0, 0.9, 0], scale: [0.6, 0.6, 0.6], properties: { lint_ignore: 'PENETRATION' } },
  ]);
  const nestedScene = createAgentScene(nestedRecipe);
  const nestedGate = runSceneGate({ recipe: nestedScene.exportRecipe(), parts: nestedScene.parts, revision: nestedScene.revision });
  assert.equal(nestedGate.ok, true);
  assert.equal(nestedGate.findings.length, 0);
  assert.equal(nestedGate.counts.suppressed, 1);
});

test('cold-recipes, scene references, Studio templates, and tool-cost sampleRecipe pass compiler gate with zero false positives', async () => {
  await loadAllAgentSceneModules();
  await loadMeshBooleans();
  await loadPhysicsEngine();

  const sampleGrade = gradeRecipeWithLinter(sampleRecipe());
  assert.equal(sampleGrade.ok, true);
  assert.equal(sampleGrade.clean, true, 'measure-tool-cost sampleRecipe has 0 linter findings');

  const suites = collectSuiteRecipes();
  const cold = gradeSuiteBaseline(suites.cold);
  assert.equal(cold.compilerPass, cold.total, 'all 6 cold-recipes pass compiler gate');
  assert.equal(cold.taxonomy.NON_MANIFOLD ?? 0, 0);
  assert.equal(cold.taxonomy.INVERTED_NORMALS ?? 0, 0);
  assert.equal(cold.taxonomy.SCALE_ANOMALY ?? 0, 0);
  assert.equal(cold.taxonomy.FLOATING ?? 0, 0);

  const sceneRefs = gradeSuiteBaseline(suites.sceneReferences);
  assert.equal(sceneRefs.compilerPass, sceneRefs.total);
  assert.equal(sceneRefs.zeroFindingCount, sceneRefs.total, 'all 12 scene references are 100% clean');

  const refs = gradeSuiteBaseline(suites.references);
  assert.equal(refs.compilerPass, refs.total, 'all 55 benchmark references pass compiler gate');
  assert.equal(refs.taxonomy.SCALE_ANOMALY ?? 0, 0);

  const templates = gradeSuiteBaseline(suites.templates);
  assert.equal(templates.compilerPass, templates.total);
  assert.equal(templates.zeroFindingCount, templates.total, 'all 6 Studio templates are 100% clean');
  assert.equal(templates.taxonomy.PENETRATION ?? 0, 0);
  assert.equal(templates.taxonomy.SCALE_ANOMALY ?? 0, 0);
  assert.equal(templates.taxonomy.FLOATING ?? 0, 0);

  const syntheticBaseline = {
    bench: 'baseline',
    recordsByModel: {
      haiku: [{ task: 'crate', pass: true, toolCalls: 4, inputTokens: 1000, outputTokens: 200 }],
      sonnet: [{ task: 'crate', pass: true, toolCalls: 3, inputTokens: 900, outputTokens: 150 }],
    },
  };
  const metrics = summarizeRunMetrics(syntheticBaseline);
  assert.equal(metrics.linter, 'off');
  assert.ok(metrics.tasks > 0);
  assert.ok(metrics.byModel.haiku && metrics.byModel.sonnet);
});

test('MCP server --linter on|off toggles lint payload on scene_create and scene_apply without changing schemas', async () => {
  const sampleLint = {
    ok: true,
    stage: 'gate',
    counts: { errors: 0, warnings: 1, info: 0, suppressed: 0, truncated: 0 },
    findings: [{ code: 'FLOATING', severity: 'warning', node_id: 'crate', message: 'floats 1 m' }],
  };
  const sessionId = '00000000-0000-4000-8000-000000000000';
  const fakeRuntime = {
    async close() {},
    async create() {
      return { sessionId, revision: 0, lint: sampleLint };
    },
    async apply() {
      return { sessionId, revision: 1, committed: true, lint: sampleLint };
    },
  };

  async function runWithLinter(linter) {
    const server = createAgentMcpServer(fakeRuntime, { linter });
    const client = new Client({ name: 'test-linter-toggle', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const created = (await client.callTool({ name: 'scene_create', arguments: { recipe: makeBoxRecipe([{ id: 'a' }]) } })).structuredContent;
      const applied = (await client.callTool({ name: 'scene_apply', arguments: { sessionId, expectedRevision: 0, operations: [{ type: 'set-node', id: 'a', translation: [0, 1, 0] }] } })).structuredContent;
      return { created, applied };
    } finally {
      await client.close();
      await server.close();
    }
  }

  const enabled = await runWithLinter(true);
  assert.deepEqual(enabled.created.lint, sampleLint);
  assert.deepEqual(enabled.applied.lint, sampleLint);

  const disabled = await runWithLinter(false);
  assert.equal(Object.hasOwn(disabled.created, 'lint'), false);
  assert.equal(Object.hasOwn(disabled.applied, 'lint'), false);
});

test('crucible inspect supports crucible.scene JSON recipes with --linter on|off', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'crucible-linter-cli-'));
  try {
    const recipePath = join(folder, 'floating.recipe.json');
    writeFileSync(recipePath, JSON.stringify(makeBoxRecipe([
      { id: 'floor', translation: [0, -0.05, 0], scale: [6, 0.1, 6] },
      { id: 'crate', translation: [0, 2, 0], scale: [1, 1, 1] },
    ])));

    const outputOn = [];
    const exitStrict = await runInspectCommand([recipePath, '--json', '--strict', '--max-problems', '5'], {
      log: line => outputOn.push(line),
      error: () => {},
    });
    assert.equal(exitStrict, 1);
    const parsedOn = JSON.parse(outputOn.join('\n'));
    assert.equal(parsedOn.format, 'crucible.scene');
    assert.equal(parsedOn.lint.findings[0].code, 'FLOATING');

    const outputOff = [];
    const exitOff = await runInspectCommand([recipePath, '--json', '--strict', '--linter', 'off'], {
      log: line => outputOff.push(line),
      error: () => {},
    });
    assert.equal(exitOff, 0);
    const parsedOff = JSON.parse(outputOff.join('\n'));
    assert.equal(parsedOff.lint.findings.length, 0);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('packages/linter builds standalone dist/index.mjs and keeps pure-CPU import boundary', () => {
  const cleanEnv = { ...process.env, NODE_V8_COVERAGE: '' };
  execFileSync(process.execPath, [join(ROOT, 'packages/linter/scripts/build.mjs')], { cwd: ROOT, env: cleanEnv });
  const distRecipe = makeBoxRecipe([
    { id: 'floor', translation: [0, -0.05, 0], scale: [4, 0.1, 4] },
    { id: 'floating', translation: [0, 2, 0], scale: [1, 1, 1] },
  ]);
  const childScript = [
    "import assert from 'node:assert/strict';",
    "import { createAgentScene } from './src/agent-scene.js';",
    "import * as distModule from './packages/linter/dist/index.mjs';",
    `const scene = createAgentScene(${JSON.stringify(distRecipe)});`,
    'const report = distModule.runSceneGate({ recipe: scene.exportRecipe(), parts: scene.parts, revision: scene.revision });',
    "assert.equal(report.findings[0].code, 'FLOATING');",
  ].join('\n');
  execFileSync(process.execPath, ['--input-type=module', '-e', childScript], { cwd: ROOT, env: cleanEnv });

  const forbiddenImports = [/renderer\.js$/, /agent-scene\.js$/, /agent-scene-modules\.js$/, /glaze-webgpu\.js$/, /webgl/i];
  const forbiddenGlobals = /\b(window|document|HTMLCanvasElement|OffscreenCanvas|WebGL2RenderingContext|WebGLRenderingContext)\b/;
  const importPattern = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const visited = new Set();
  const queue = [resolve(ROOT, 'packages/linter/index.mjs')];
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
  assert.ok(visited.size >= 10, 'walked transitive import closure of packages/linter');
});
