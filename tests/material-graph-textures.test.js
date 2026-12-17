import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { exportGlb } from '../src/export.js';
import { evaluateField, pointSetContext } from '../src/mesh-fields.js';
import '../src/field-textures.js';
import { bakeMaterialGraph, checkMaterialGraphWork, compileMaterialGraph, normalizeMaterialGraph } from '../src/material-graph.js';
import { MATERIAL_GRAPH_OPERATORS } from '../src/material-name-lists.js';
import { bakeMaterialPattern, normalizeMaterialPattern } from '../src/material-patterns.js';
import { NODE_CATALOG } from '../src/studio-node-editor-catalog.js';
import {
  compileShaderGraphToMaterial,
  connectSockets,
  createNodeInstance,
  decompileMaterialToGraph,
} from '../src/studio-node-editor-compile.js';

const POINTS = [
  [0.13, 0.27, 0.41],
  [0.72, 0.19, -0.35],
  [0.51, 0.84, 0.12],
  [-0.44, 0.63, 0.91],
];

function fieldValueAt(expression, point) {
  const normals = new Float64Array(3);
  return evaluateField(expression, pointSetContext(new Float64Array(point), normals)).values[0];
}

function graphEvaluateAt(node, u, v) {
  return compileMaterialGraph({ height: node }).outputs.height.evaluate(u, v);
}

function sampleGrid(evaluate, side = 32) {
  const values = new Float64Array(side * side);
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      values[row * side + column] = evaluate((column + 0.5) / side, (row + 0.5) / side);
    }
  }
  return values;
}

function bufferDigest(bytes) {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

test('MATERIAL_GRAPH_OPERATORS registers texture, magic, and gabor', () => {
  for (const name of ['texture', 'magic', 'gabor']) {
    assert.ok(MATERIAL_GRAPH_OPERATORS.includes(name), `${name} in MATERIAL_GRAPH_OPERATORS`);
  }
});

test('material-graph texture operator matches field-textures evaluators across all 4 types', () => {
  const specs = [
    { type: 'fractal', fractal: 'fbm', scale: 2.5, seed: 3, octaves: 4, roughness: 0.7, lacunarity: 2.1, distortion: 0.4, w: 0.25 },
    { type: 'fractal', fractal: 'multifractal', scale: 3, seed: 5, octaves: 5, offset: 0.9, w: 0.6 },
    { type: 'fractal', fractal: 'hybrid', scale: 2, seed: 7, octaves: 4, gain: 1.5 },
    { type: 'fractal', fractal: 'ridged', scale: 3.2, seed: 9, octaves: 6, offset: 1, gain: 2, distortion: 0.3 },
    { type: 'fractal', fractal: 'hetero', scale: 2.2, seed: 11, octaves: 4, offset: 0.5 },
    { type: 'cells', scale: 2.3, seed: 4, metric: 'euclidean', output: 'f1', jitter: 0.8 },
    { type: 'cells', scale: 3, seed: 6, metric: 'manhattan', output: 'f2MinusF1', w: 0.4 },
    { type: 'cells', scale: 2, seed: 8, metric: 'chebyshev', output: 'f2' },
    { type: 'cells', scale: 2.5, seed: 10, metric: 'minkowski', exponent: 3, output: 'smoothF1', smoothness: 0.6 },
    { type: 'cells', scale: 3, seed: 12, metric: 'euclidean', output: 'cell' },
    { type: 'magic', scale: 2.4, seed: 3, depth: 3, distortion: 1.5 },
    { type: 'gabor', scale: 2.1, seed: 5, impulses: 3, bandwidth: 1.4, frequency: 3, direction: 0.7 },
  ];
  for (const spec of specs) {
    for (const point of POINTS) {
      const fromField = fieldValueAt({ texture: spec }, point);
      const fromGraph = graphEvaluateAt({ texture: { ...spec, at: { vec: point } } }, 0.25, 0.75);
      assert.equal(fromGraph, fromField, `${spec.type} at ${point.join(',')}`);
      assert.ok(fromGraph >= 0 && fromGraph <= 1, `${spec.type} bounded`);
    }
  }
});

test('texture node samples (u, v, 0) by default, supports warp and expression w, and tiles when warped over uv', () => {
  const grid = sampleGrid(u => graphEvaluateAt({ texture: { type: 'magic', scale: 3, seed: 2, depth: 3 } }, u, 0.35));
  assert.ok(grid.every(value => value >= 0 && value <= 1));
  assert.ok(new Set(grid).size > 8);

  const plain = sampleGrid((u, v) => graphEvaluateAt({ texture: { type: 'gabor', scale: 4, seed: 1 } }, u, v));
  const warped = sampleGrid((u, v) => graphEvaluateAt({
    texture: { type: 'gabor', scale: 4, seed: 1, warp: { node: { noise: { scale: 2 } }, strength: 0.5 } },
  }, u, v));
  assert.notDeepEqual(warped, plain);

  const flatW = graphEvaluateAt({ texture: { type: 'fractal', fractal: 'ridged', scale: 2, seed: 3, w: 0 } }, 0.2, 0.4);
  const exprW = graphEvaluateAt({ texture: { type: 'fractal', fractal: 'ridged', scale: 2, seed: 3, w: { uv: 'u' } } }, 0.5, 0.4);
  assert.notEqual(flatW, exprW);
  assert.equal(
    graphEvaluateAt({ texture: { type: 'fractal', fractal: 'ridged', scale: 2, seed: 3, w: { uv: 'u' } } }, 0, 0.4),
    graphEvaluateAt({ texture: { type: 'fractal', fractal: 'ridged', scale: 2, seed: 3, w: 0 } }, 0, 0.4),
  );
});

test('first-class magic and gabor nodes match texture when w is 0 and respond to w and options', () => {
  for (const [u, v] of [[0.12, 0.34], [0.67, 0.89]]) {
    assert.equal(
      graphEvaluateAt({ magic: { scale: 3, seed: 7, depth: 3, distortion: 1.5 } }, u, v),
      graphEvaluateAt({ texture: { type: 'magic', scale: 3, seed: 7, depth: 3, distortion: 1.5 } }, u, v),
    );
    assert.equal(
      graphEvaluateAt({ gabor: { scale: 3, seed: 7, impulses: 3, bandwidth: 1.2, frequency: 2.5, direction: 0.6 } }, u, v),
      graphEvaluateAt({ texture: { type: 'gabor', scale: 3, seed: 7, impulses: 3, bandwidth: 1.2, frequency: 2.5, direction: 0.6 } }, u, v),
    );
  }
  const magicZeroW = sampleGrid((u, v) => graphEvaluateAt({ magic: { scale: 3, seed: 2, depth: 2, distortion: 0 } }, u, v));
  const magicShiftedW = sampleGrid((u, v) => graphEvaluateAt({ magic: { scale: 3, seed: 2, depth: 2, distortion: 0, w: 0.7 } }, u, v));
  assert.notDeepEqual(magicShiftedW, magicZeroW);

  const gaborBase = sampleGrid((u, v) => graphEvaluateAt({ gabor: { scale: 3, seed: 5 } }, u, v));
  assert.notDeepEqual(sampleGrid((u, v) => graphEvaluateAt({ gabor: { scale: 3, seed: 5, w: 0.4 } }, u, v)), gaborBase);
  assert.notDeepEqual(sampleGrid((u, v) => graphEvaluateAt({ gabor: { scale: 3, seed: 5, direction: 1.2 } }, u, v)), gaborBase);
  assert.notDeepEqual(sampleGrid((u, v) => graphEvaluateAt({ gabor: { scale: 3, seed: 5, impulses: 4 } }, u, v)), gaborBase);
  assert.notDeepEqual(sampleGrid((u, v) => graphEvaluateAt({ gabor: { scale: 3, seed: 5, bandwidth: 2.5 } }, u, v)), gaborBase);
  assert.notDeepEqual(sampleGrid((u, v) => graphEvaluateAt({ gabor: { scale: 3, seed: 5, frequency: 5 } }, u, v)), gaborBase);
});

test('extended noise supports multifractal, hybrid, hetero, distortion, and w while keeping legacy defaults byte-identical', () => {
  const grids = {};
  for (const kind of ['fbm', 'ridged', 'billow', 'multifractal', 'hybrid', 'hetero']) {
    const useFractalKey = ['multifractal', 'hybrid', 'hetero'].includes(kind);
    const node = { noise: { scale: 4, seed: 3, octaves: 5, ...(useFractalKey ? { fractal: kind } : { kind }) } };
    grids[kind] = sampleGrid((u, v) => graphEvaluateAt(node, u, v));
    assert.ok(grids[kind].every(value => value >= 0 && value <= 1), `${kind} stays in 0..1`);
    if (useFractalKey) {
      assert.deepEqual(
        sampleGrid((u, v) => graphEvaluateAt({ noise: { scale: 4, seed: 3, octaves: 5, kind } }, u, v)),
        grids[kind],
      );
    }
  }
  assert.equal(new Set(Object.values(grids).map(values => bufferDigest(values.buffer))).size, 6);

  // `w` and `distortion` alter the extended noise output smoothly.
  const baseHetero = grids.hetero;
  assert.notDeepEqual(sampleGrid((u, v) => graphEvaluateAt({ noise: { scale: 4, seed: 3, octaves: 5, kind: 'hetero', w: 0.5 } }, u, v)), baseHetero);
  assert.notDeepEqual(sampleGrid((u, v) => graphEvaluateAt({ noise: { scale: 4, seed: 3, octaves: 5, kind: 'hetero', distortion: 0.8 } }, u, v)), baseHetero);
  assert.notDeepEqual(sampleGrid((u, v) => graphEvaluateAt({ noise: { scale: 4, seed: 3, octaves: 5, kind: 'fbm', w: 0.5 } }, u, v)), grids.fbm);
});

test('extended voronoi supports metrics (euclidean, manhattan, chebyshev, minkowski), exponent, and w', () => {
  const read = (metric, output = 'distance', extra = {}) => sampleGrid(
    (u, v) => graphEvaluateAt({ voronoi: { scale: 4, seed: 5, metric, output, ...extra } }, u, v),
  );
  const chebyshev = read('chebyshev');
  const euclidean = read('euclidean');
  const manhattan = read('manhattan');
  for (let i = 0; i < euclidean.length; i++) {
    assert.ok(chebyshev[i] <= euclidean[i] + 1e-12, `chebyshev <= euclidean at ${i}`);
    assert.ok(euclidean[i] <= manhattan[i] + 1e-12, `euclidean <= manhattan at ${i}`);
  }
  const minkowski1 = read('minkowski', 'distance', { exponent: 1 });
  const minkowski2 = read('minkowski', 'distance', { exponent: 2 });
  for (let i = 0; i < manhattan.length; i++) {
    assert.ok(Math.abs(minkowski1[i] - manhattan[i]) < 1e-12);
    assert.ok(Math.abs(minkowski2[i] - euclidean[i]) < 1e-12);
  }
  assert.notDeepEqual(read('euclidean', 'distance', { w: 0.5 }), euclidean);
  assert.deepEqual(read('manhattan', 'edge'), read('manhattan', 'f2MinusF1'));
  for (const output of ['distance', 'edge', 'cell', 'f2', 'f2MinusF1', 'smoothF1']) {
    const values = read('manhattan', output, output === 'smoothF1' ? { smoothness: 0.5 } : {});
    assert.ok(values.every(value => value >= 0 && value <= 1), output);
  }
});

test('deterministic work-cost accounting and boundary validation cover all new texture options', () => {
  const fractalLow = compileMaterialGraph({ roughness: { texture: { type: 'fractal', octaves: 2 } } }).cost;
  const fractalHigh = compileMaterialGraph({ roughness: { texture: { type: 'fractal', octaves: 6, distortion: 1, w: 0.5 } } }).cost;
  assert.ok(fractalHigh > fractalLow);

  const cells3d = compileMaterialGraph({ roughness: { voronoi: { metric: 'manhattan' } } }).cost;
  const cells4d = compileMaterialGraph({ roughness: { voronoi: { metric: 'manhattan', w: 0.5 } } }).cost;
  assert.ok(cells4d > cells3d * 3);
  assert.throws(() => checkMaterialGraphWork(compileMaterialGraph({ roughness: { voronoi: { metric: 'manhattan', w: 0.5 } } }), 512), /work units/);
  assert.doesNotThrow(() => checkMaterialGraphWork(compileMaterialGraph({ roughness: { voronoi: { metric: 'manhattan', w: 0.5 } } }), 256));

  const magicLow = compileMaterialGraph({ roughness: { magic: { depth: 1 } } }).cost;
  const magicHigh = compileMaterialGraph({ roughness: { magic: { depth: 8 } } }).cost;
  assert.ok(magicHigh > magicLow);

  const gaborLow = compileMaterialGraph({ roughness: { gabor: { impulses: 1 } } }).cost;
  const gaborHigh = compileMaterialGraph({ roughness: { gabor: { impulses: 4 } } }).cost;
  assert.ok(gaborHigh > gaborLow);

  assert.throws(() => compileMaterialGraph({ roughness: { texture: 'bad' } }), /texture takes/);
  assert.throws(() => compileMaterialGraph({ roughness: { texture: { type: 'plasma' } } }), /texture type must be one of/);
  assert.throws(() => compileMaterialGraph({ roughness: { texture: { type: 'magic', w: 1 } } }), /does not take "w"/);
  assert.throws(() => compileMaterialGraph({ roughness: { magic: { scale: 0 } } }), /magic scale must be above 0/);
  assert.throws(() => compileMaterialGraph({ roughness: { magic: { depth: 11 } } }), /magic depth must be a whole number from 0 to 10/);
  assert.throws(() => compileMaterialGraph({ roughness: { magic: { w: [1, 2, 3] } } }), /magic "w" needs a number/);
  assert.throws(() => compileMaterialGraph({ roughness: { gabor: { impulses: 5 } } }), /gabor impulses must be a whole number from 1 to 4/);
  assert.throws(() => compileMaterialGraph({ roughness: { gabor: { bandwidth: 0.1 } } }), /gabor bandwidth must be a number from 0\.25 to 4/);
  assert.throws(() => compileMaterialGraph({ roughness: { noise: { kind: 'fbm', fractal: 'ridged' } } }), /cannot set different values/);
  assert.throws(() => compileMaterialGraph({ roughness: { voronoi: { metric: 'manhattan', exponent: 3 } } }), /exponent only applies to metric "minkowski"/);
  assert.throws(() => compileMaterialGraph({ roughness: { voronoi: { metric: 'taxicab' } } }), /voronoi metric must be one of euclidean, manhattan, chebyshev, minkowski/);
});

test('Studio shader nodes support magic_texture, gabor_texture, and extended noise/voronoi round-trips', () => {
  assert.ok(NODE_CATALOG.shader.magic_texture);
  assert.ok(NODE_CATALOG.shader.gabor_texture);
  assert.ok(NODE_CATALOG.shader.noise_texture.params.find(param => param.id === 'kind').choices.includes('hetero'));
  assert.ok(NODE_CATALOG.shader.noise_texture.params.find(param => param.id === 'distortion'));
  assert.ok(NODE_CATALOG.shader.noise_texture.params.find(param => param.id === 'w'));
  assert.ok(NODE_CATALOG.shader.voronoi_texture.params.find(param => param.id === 'metric').choices.includes('manhattan'));
  assert.ok(NODE_CATALOG.shader.voronoi_texture.params.find(param => param.id === 'exponent'));
  assert.ok(NODE_CATALOG.shader.voronoi_texture.params.find(param => param.id === 'w'));

  const bsdf = createNodeInstance('shader', 'principled_bsdf', { x: 400, y: 40 }, {}, 'principled_bsdf-1');
  const out = createNodeInstance('shader', 'material_output', { x: 640, y: 40 }, {}, 'material_output-1');
  const uv = createNodeInstance('shader', 'uv_coord', { x: 0, y: 40 }, { space: 'uv' }, 'uv_coord-1');
  const magic = createNodeInstance('shader', 'magic_texture', { x: 180, y: 0 }, { scale: 5, seed: 2, depth: 4, distortion: 2.2, w: 0.3 }, 'magic_texture-1');
  const gabor = createNodeInstance('shader', 'gabor_texture', { x: 180, y: 180 }, { scale: 7, seed: 3, impulses: 3, bandwidth: 1.5, frequency: 3, direction: 0.8, w: 0.2 }, 'gabor_texture-1');
  const noise = createNodeInstance('shader', 'noise_texture', { x: 180, y: 360 }, { scale: 5, octaves: 4, seed: 1, kind: 'hetero', distortion: 0.6, w: 0.4 }, 'noise_texture-1');
  const voronoi = createNodeInstance('shader', 'voronoi_texture', { x: 180, y: 540 }, { scale: 6, seed: 2, output: 'f2MinusF1', metric: 'minkowski', exponent: 3.5, jitter: 0.9, w: 0.1 }, 'voronoi_texture-1');

  let graph = { domain: 'shader', nodes: [uv, magic, gabor, noise, voronoi, bsdf, out], links: [] };
  graph = connectSockets(graph, uv.id, 'uv', magic.id, 'vector');
  graph = connectSockets(graph, magic.id, 'color', bsdf.id, 'baseColor');
  graph = connectSockets(graph, gabor.id, 'fac', bsdf.id, 'roughness');
  graph = connectSockets(graph, noise.id, 'fac', bsdf.id, 'metallic');
  graph = connectSockets(graph, voronoi.id, 'distance', bsdf.id, 'clearcoat');
  graph = connectSockets(graph, bsdf.id, 'bsdf', out.id, 'surface');

  const { materialPatch, compiledGraph } = compileShaderGraphToMaterial(graph);
  assert.ok(compiledGraph.color.ramp.value.magic);
  assert.equal(compiledGraph.color.ramp.value.magic.depth, 4);
  assert.equal(compiledGraph.color.ramp.value.magic.w, 0.3);
  assert.equal(compiledGraph.roughness.gabor.impulses, 3);
  assert.equal(compiledGraph.roughness.gabor.direction, 0.8);
  assert.equal(compiledGraph.metallic.noise.kind, 'hetero');
  assert.equal(compiledGraph.metallic.noise.distortion, 0.6);
  assert.equal(compiledGraph.clearcoat.voronoi.metric, 'minkowski');
  assert.equal(compiledGraph.clearcoat.voronoi.exponent, 3.5);

  const decompiled = decompileMaterialToGraph(materialPatch);
  assert.ok(decompiled.nodes.some(node => node.type === 'magic_texture' && node.params.depth === 4 && node.params.w === 0.3));
  assert.ok(decompiled.nodes.some(node => node.type === 'gabor_texture' && node.params.impulses === 3 && node.params.w === 0.2));
  assert.ok(decompiled.nodes.some(node => node.type === 'noise_texture' && node.params.kind === 'hetero' && node.params.distortion === 0.6));
  assert.ok(decompiled.nodes.some(node => node.type === 'voronoi_texture' && node.params.metric === 'minkowski' && node.params.exponent === 3.5));

  const recompiled = compileShaderGraphToMaterial(decompiled, materialPatch);
  assert.deepEqual(recompiled.compiledGraph, compiledGraph);

  // Decompiling `{ texture: ... }` graphs creates matching Studio shader nodes too.
  const texGraph = decompileMaterialToGraph({
    pattern: {
      type: 'graph',
      graph: {
        color: { texture: { type: 'magic', scale: 4, depth: 3, distortion: 1.5 } },
        roughness: { texture: { type: 'gabor', scale: 5, impulses: 3 } },
        metallic: { texture: { type: 'fractal', fractal: 'ridged', scale: 6, distortion: 0.4, w: 0.2 } },
        clearcoat: { texture: { type: 'cells', scale: 4, metric: 'manhattan', output: 'f1' } },
      },
    },
  });
  assert.ok(texGraph.nodes.some(node => node.type === 'magic_texture' && node.params.depth === 3));
  assert.ok(texGraph.nodes.some(node => node.type === 'gabor_texture' && node.params.impulses === 3));
  assert.ok(texGraph.nodes.some(node => node.type === 'noise_texture' && node.params.kind === 'ridged' && node.params.distortion === 0.4));
  assert.ok(texGraph.nodes.some(node => node.type === 'voronoi_texture' && node.params.metric === 'manhattan'));
});

test('createAgentScene bakes distinct pixels and valid GLBs for fractal, cells, magic, and gabor materials', () => {
  const materials = [
    {
      id: 'fractalMat',
      pattern: {
        type: 'graph',
        resolution: 256,
        graph: {
          color: { ramp: { value: { noise: { scale: 6, seed: 3, octaves: 5, fractal: 'ridged', distortion: 0.4 } }, stops: [[0, [0.1, 0.08, 0.06]], [1, [0.85, 0.72, 0.52]]] } },
          roughness: { noise: { scale: 6, seed: 3, octaves: 4, kind: 'hetero' } },
          height: { noise: { scale: 6, seed: 3, octaves: 5, fractal: 'ridged', distortion: 0.4 } },
        },
      },
    },
    {
      id: 'cellsMat',
      pattern: {
        type: 'graph',
        resolution: 256,
        graph: {
          color: { ramp: { value: { voronoi: { scale: 6, seed: 7, metric: 'manhattan', output: 'f2MinusF1' } }, stops: [[0, [0.08, 0.14, 0.2]], [1, [0.75, 0.85, 0.92]]] } },
          roughness: { voronoi: { scale: 6, seed: 7, metric: 'chebyshev', output: 'distance' } },
          height: { voronoi: { scale: 6, seed: 7, metric: 'manhattan', output: 'f2MinusF1' } },
        },
      },
    },
    {
      id: 'magicMat',
      pattern: {
        type: 'graph',
        resolution: 256,
        graph: {
          color: { ramp: { value: { magic: { scale: 5, seed: 2, depth: 4, distortion: 2 } }, stops: [[0, [0.12, 0.06, 0.22]], [1, [0.95, 0.48, 0.18]]] } },
          height: { magic: { scale: 5, seed: 2, depth: 4, distortion: 2 } },
        },
      },
    },
    {
      id: 'gaborMat',
      pattern: {
        type: 'graph',
        resolution: 256,
        graph: {
          color: { ramp: { value: { gabor: { scale: 8, seed: 5, impulses: 3, bandwidth: 1.2, frequency: 3, direction: 0.6 } }, stops: [[0, [0.09, 0.16, 0.12]], [1, [0.68, 0.84, 0.62]]] } },
          height: { gabor: { scale: 8, seed: 5, impulses: 3, bandwidth: 1.2, frequency: 3, direction: 0.6 } },
        },
      },
    },
  ];
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'orb', type: 'sphere', segments: 32, rings: 24 }],
    materials,
    nodes: materials.map((material, index) => ({
      id: `orb-${index}`,
      geometry: 'orb',
      material: material.id,
      translation: [index * 2 - 3, 0.8, 0],
    })),
  };
  const sceneA = createAgentScene(recipe);
  const sceneB = createAgentScene(recipe);
  const digests = sceneA.parts.map((part, index) => {
    const colorBytes = part.material.map.image.data;
    const normalBytes = part.material.normalMap.image.data;
    assert.equal(colorBytes.length, 256 * 256 * 4);
    assert.ok(new Set(colorBytes).size > 20, `${part.name} color map has varied pixels`);
    assert.ok(new Set(normalBytes).size > 10, `${part.name} normal map has relief`);
    assert.deepEqual(colorBytes, sceneB.parts[index].material.map.image.data);
    return bufferDigest(colorBytes);
  });
  assert.equal(new Set(digests).size, 4, 'all four procedural texture types produce distinct pixel maps');
  const glbBytes = exportGlb(sceneA.parts);
  assert.ok(glbBytes.byteLength > 1024);

  const normalized = normalizeMaterialGraph(materials[0].pattern.graph, 256);
  const baked = bakeMaterialPattern(normalizeMaterialPattern({ type: 'graph', graph: normalized, resolution: 256 }));
  assert.equal(bufferDigest(baked.map.image.data), digests[0]);
  assert.ok(bakeMaterialGraph(materials[2].pattern.graph, { resolution: 64, bump: 1 }).map.image.data.length === 64 * 64 * 4);
});
