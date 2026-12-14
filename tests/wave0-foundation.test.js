import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentScene } from '../src/agent-scene.js';
import { recipeDiagnostics } from '../src/agent-diagnostics.js';
import { createDiagnosticBag, DEFAULT_MAX_FINDINGS } from '../src/diagnostic-bag.js';
import { createSceneBvhCache } from '../src/scene-bvh-cache.js';
import { orientedSize } from '../src/oriented-size.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function twoBoxRecipe(topY = 2) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [{ id: 'matte', color: [0.7, 0.7, 0.7] }],
    nodes: [
      { id: 'floor', geometry: 'cube', material: 'matte', translation: [0, 0, 0], scale: [4, 0.5, 4] },
      { id: 'crate', geometry: 'cube', material: 'matte', translation: [0, topY, 0], scale: [1, 1, 1] },
    ],
  };
}

test('DiagnosticBag ranks by severity and priority, caps at Top-5, deduplicates, and honors lint_ignore', () => {
  const bag = createDiagnosticBag({
    ignore: {
      rug: ['PENETRATION'],
      lamp: [{ code: 'FLOATING', peer: 'ceiling' }],
    },
  });

  assert.equal(bag.addInfo('INFO_LOW', { node_id: 'a', message: 'info note' }), true);
  assert.equal(bag.addWarning('PENETRATION', { node_id: 'rug', peer_node_id: 'leg', message: 'ignored by node rule' }), false);
  assert.equal(bag.addWarning('FLOATING', { node_id: 'lamp', peer_node_id: 'ceiling', message: 'ignored by peer rule' }), false);
  assert.equal(bag.addWarning('FLOATING', { node_id: 'lamp', peer_node_id: 'floor', message: 'not ignored for other peer', priority: 1 }), true);
  assert.equal(bag.addError('INVALID_PARAM', { node_id: 'chair', message: 'bad width', priority: 1 }), true);
  assert.equal(bag.addError('INVALID_PARAM', { node_id: 'chair', message: 'bad width', priority: 1 }), false, 'duplicate error skipped');
  assert.equal(bag.addError('CYCLIC_CONSTRAINT', { node_id: 'table', message: 'loop detected', priority: 10 }), true);
  assert.equal(bag.addWarning('PENETRATION', { node_id: 'leg', peer_node_id: 'table', message: 'penetrates 3 cm', priority: 5, measured: { depth_m: 0.03 }, fix_hint: 'Raise leg by 0.03 m' }), true);
  assert.equal(bag.addWarning('POLY_BUDGET', { node_id: 'statue', message: 'over triangle budget', priority: 0 }), true);
  assert.equal(bag.addInfo('INFO_EXTRA', { node_id: 'b', message: 'truncated info' }), true);

  const result = bag.toResult({ stage: 'linter' });
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'linter');
  assert.equal(result.findings.length, DEFAULT_MAX_FINDINGS);
  assert.equal(result.counts.errors, 2);
  assert.equal(result.counts.warnings, 3);
  assert.equal(result.counts.info, 2);
  assert.equal(result.counts.suppressed, 2);
  assert.equal(result.counts.truncated, 2);
  assert.deepEqual(
    result.findings.map(entry => `${entry.severity}:${entry.code}:${entry.node_id}`),
    [
      'error:CYCLIC_CONSTRAINT:table',
      'error:INVALID_PARAM:chair',
      'warning:PENETRATION:leg',
      'warning:FLOATING:lamp',
      'warning:POLY_BUDGET:statue',
    ],
  );
  assert.deepEqual(result.findings[2].measured, { depth_m: 0.03 });
  assert.equal(result.findings[2].fix_hint, 'Raise leg by 0.03 m');
});

test('DiagnosticBag supports collect mode, failFast throw compatibility, merge, and agent-diagnostics integration', () => {
  const collectBag = createDiagnosticBag();
  const captured = collectBag.capture(() => {
    throw new TypeError('bad field type');
  }, 'INVALID_PARAM', { node_id: 'box', path: 'nodes[0].scale' });
  assert.equal(captured.ok, false);
  assert.equal(collectBag.hasErrors, true);
  assert.throws(() => collectBag.throwIfErrors(), TypeError);

  const fastBag = createDiagnosticBag({ failFast: true });
  assert.throws(
    () => fastBag.capture(() => {
      throw new RangeError('immediate failure');
    }),
    RangeError,
  );
  assert.throws(
    () => fastBag.addError('UNKNOWN_REF', { message: 'missing node' }),
    /UNKNOWN_REF: missing node/,
  );

  const merged = createDiagnosticBag({ maxFindings: 2 });
  merged.merge(collectBag);
  assert.equal(merged.size, 1);

  const unusedRecipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'used', type: 'box', bevel: 0 },
      { id: 'orphan', type: 'box', bevel: 0 },
    ],
    materials: [
      { id: 'used-mat', color: [0.5, 0.5, 0.5] },
      { id: 'orphan-mat', color: [0.2, 0.2, 0.2], clearcoat: 0.5, tag: 'unlit' },
    ],
    nodes: [{ id: 'part', geometry: 'used', material: 'used-mat' }],
    camera: { eye: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { world: 'studio', areaLights: [] },
  };
  const recipeBag = createDiagnosticBag({ maxFindings: 2 });
  recipeBag.merge(recipeDiagnostics(unusedRecipe));
  const summary = recipeBag.toResult({ stage: 'recipe' });
  assert.equal(summary.ok, true);
  assert.equal(summary.findings[0].severity, 'warning');
  assert.equal(summary.findings[0].code, 'ignored-material-field');
  assert.equal(summary.findings.length, 2);
  assert.ok(summary.counts.truncated >= 1);
});

test('SceneBvhCache caches within one revision, invalidates on revision change, and stays synced with createAgentScene', () => {
  const bvhCache = createSceneBvhCache();
  const scene = createAgentScene(twoBoxRecipe(2), {}, { bvhCache });
  assert.equal(scene.bvhCache, bvhCache);

  const world0 = bvhCache.getWorldBvh(scene.revision, scene.parts);
  const world0Again = bvhCache.getWorldBvh(scene.revision, scene.parts);
  assert.ok(world0 !== null);
  assert.equal(world0, world0Again, 'world BVH is reused within the same revision');

  const hitDown0 = bvhCache.raycast(scene.revision, scene.parts, [0, 5, 0], [0, -1, 0]);
  assert.equal(hitDown0.hit, true);
  assert.equal(hitDown0.partName, 'crate');
  assert.ok(Math.abs(hitDown0.distance - 2.5) < 1e-5);

  const throughCrate = bvhCache.raycast(scene.revision, scene.parts, [0, 5, 0], [0, -1, 0], { ignorePartNames: ['crate'] });
  assert.equal(throughCrate.hit, true);
  assert.equal(throughCrate.partName, 'floor');
  assert.ok(Math.abs(throughCrate.distance - 4.75) < 1e-5);

  const boundsMap = bvhCache.getPartBounds(scene.revision, scene.parts);
  const floorPart = scene.parts.find(part => part.name === 'floor');
  assert.deepEqual(boundsMap.get('floor').size, orientedSize(floorPart.geometry.positions, floorPart.matrix));

  const partBvh0 = bvhCache.getPartBvh(scene.revision, floorPart);
  assert.equal(bvhCache.getPartBvh(scene.revision, floorPart), partBvh0, 'per-part BVH is reused within same revision');

  const localIndex0 = bvhCache.getLocalMeshIndex(floorPart.geometry);
  assert.ok(localIndex0 !== null);
  assert.equal(bvhCache.stats().worldBuilds, 1);
  assert.equal(bvhCache.stats().tracerBuilds, 1);
  assert.equal(bvhCache.stats().partBuilds, 1);
  assert.equal(bvhCache.stats().localIndexBuilds, 1);

  scene.apply([{ type: 'set-node', id: 'crate', translation: [0, 3, 0] }], { expectedRevision: scene.revision });
  assert.equal(scene.revision, 1);
  assert.equal(bvhCache.revision, null, 'commit invalidates the revision-keyed cache');

  const world1 = bvhCache.getWorldBvh(scene.revision, scene.parts);
  assert.notEqual(world1, world0, 'new revision rebuilds the world BVH');

  const hitDown1 = bvhCache.raycast(scene.revision, scene.parts, [0, 5, 0], [0, -1, 0]);
  assert.equal(hitDown1.hit, true);
  assert.equal(hitDown1.partName, 'crate');
  assert.ok(Math.abs(hitDown1.distance - 1.5) < 1e-5, 'updated transform reflects new crate height');

  const floorPartAfter = scene.parts.find(part => part.name === 'floor');
  assert.equal(bvhCache.getLocalMeshIndex(floorPartAfter.geometry), localIndex0, 'immutable local mesh index survives revision bump');
  assert.equal(bvhCache.stats().worldBuilds, 2);
  assert.equal(bvhCache.stats().tracerBuilds, 2);
  assert.equal(bvhCache.stats().localIndexBuilds, 1);
  assert.ok(bvhCache.stats().invalidations >= 1);
});

test('pure-CPU Wave 0 modules and BVH kernels import zero DOM, WebGL, renderer, or agent-scene modules', () => {
  const roots = [
    'src/scene-bvh-cache.js',
    'src/diagnostic-bag.js',
    'src/node-bounds.js',
    'src/oriented-size.js',
    'src/mesh-query.js',
    'src/triangle-bvh.js',
    'src/ray-query.js',
  ];
  const forbiddenImportPatterns = [
    /renderer\.js$/,
    /agent-scene\.js$/,
    /agent-scene-modules\.js$/,
    /glaze-webgpu\.js$/,
    /canvas/,
    /webgl/i,
  ];
  const forbiddenGlobals = /\b(window|document|HTMLCanvasElement|OffscreenCanvas|WebGL2RenderingContext|WebGLRenderingContext)\b/;
  const importPattern = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;

  const visited = new Set();
  const queue = roots.map(relativePath => resolve(ROOT, relativePath));
  while (queue.length > 0) {
    const filePath = queue.pop();
    if (visited.has(filePath)) {
      continue;
    }
    visited.add(filePath);
    const source = readFileSync(filePath, 'utf8');
    assert.equal(
      forbiddenGlobals.test(source),
      false,
      `${filePath} references a forbidden browser/WebGL global`,
    );
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) {
        continue;
      }
      const resolved = resolve(dirname(filePath), specifier);
      for (const pattern of forbiddenImportPatterns) {
        assert.equal(
          pattern.test(resolved),
          false,
          `${filePath} imports forbidden module ${specifier}`,
        );
      }
      queue.push(resolved);
    }
  }
  assert.ok(visited.size >= roots.length, 'walked full transitive closure');
});
