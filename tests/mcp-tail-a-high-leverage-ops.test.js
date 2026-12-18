import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { inspectAssetMeshFile } from '../scripts/mcp-mesh-files.mjs';
import { createAgentScene, AGENT_SCENE_CAPABILITIES } from '../src/agent-scene.js';
import { describeApplication } from '../src/agent-apply-report.js';
import { agentSceneModulesNeeded } from '../src/agent-scene-modules.js';
import { checkExportFormatOptions } from '../src/export-format-options.js';
import { normalizeExportVariants, resolveSceneExportVariants } from '../src/export-scene-variants.js';
import { exportGlb } from '../src/export.js';
import { GLB_EXPORT_NOTES } from '../src/glb-export-omissions.js';
import { box } from '../src/geometry.js';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function decodeGlbJson(buffer) {
  const bytes = new Uint8Array(buffer);
  const jsonLength = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
}

async function connectMcp(context, runtime) {
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'tail-a-4198-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

function highLowBakeRecipe(bakeFrom, extra = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'high', type: 'mesh', base: { type: 'grid', segments: 12 }, stack: [{ op: 'wave', height: 0.2, width: 0.4, narrowness: 1 }] },
      { id: 'high-b', type: 'mesh', base: { type: 'grid', segments: 8 }, edits: [{ op: 'translate', offset: [0, 0.05, 0] }] },
      { id: 'low', type: 'grid', segments: 1 },
    ],
    materials: [
      { id: 'high-mat', color: [0.8, 0.25, 0.15], roughness: 0.35, metallic: 0.8, emission: 0.5, emissiveColor: [0.2, 0.6, 0.9] },
      { id: 'high-b-mat', color: [0.15, 0.7, 0.25], roughness: 0.75, metallic: 0.1 },
      { id: 'low-mat', color: [0.6, 0.6, 0.6], bakeFrom, ...extra },
    ],
    nodes: [
      { id: 'high-node', geometry: 'high', material: 'high-mat' },
      { id: 'high-b-node', geometry: 'high-b', material: 'high-b-mat' },
      { id: 'low-node', geometry: 'low', material: 'low-mat' },
    ],
    camera: { eye: [0, 2, 2], target: [0, 0, 0], fov: 45 },
  };
}

test('bakeFrom supports packed ORM sharing one image across occlusionMap, metallicRoughnessMap and GLB export', () => {
  const scene = createAgentScene(highLowBakeRecipe({
    geometry: 'high',
    maps: ['normal', 'orm'],
    resolution: 16,
    cage: 0.5,
    rayDistance: 0.5,
    bleed: 2,
    rays: 4,
    seed: 7,
  }));
  const lowPart = scene.parts.find(part => part.name === 'low-node');
  assert.ok(lowPart.material.normalMap, 'normalMap bound');
  assert.ok(lowPart.material.ormMap, 'ormMap bound');
  assert.ok(lowPart.material.occlusionMap, 'occlusionMap bound');
  assert.ok(lowPart.material.metallicRoughnessMap, 'metallicRoughnessMap bound');
  assert.equal(lowPart.material.occlusionMap.image, lowPart.material.metallicRoughnessMap.image, 'ORM shares one image across occlusion and metallicRoughness');
  assert.equal(lowPart.material.ormMap.image, lowPart.material.occlusionMap.image);
  assert.equal(lowPart.material.bakedDetail.packedOrm, true);
  assert.deepEqual(lowPart.material.bakedDetail.maps, ['normal', 'orm']);
  // Verify G (roughness ~0.35 -> ~89) and B (metallic ~0.8 -> ~204) and A (255) in the packed ORM pixels.
  const ormData = lowPart.material.ormMap.image.data;
  const center = (8 * 16 + 8) * 4;
  assert.ok(Math.abs(ormData[center + 1] - Math.round(0.35 * 255)) <= 2, 'roughness packed in G');
  assert.ok(Math.abs(ormData[center + 2] - Math.round(0.8 * 255)) <= 2, 'metallic packed in B');
  assert.equal(ormData[center + 3], 255, 'alpha is 255');
  // GLB export embeds 2 images total (1 normal + 1 shared ORM), not 3.
  const glb = decodeGlbJson(exportGlb([lowPart], {}));
  assert.equal(glb.images.length, 2);
  const mat = glb.materials[0];
  assert.equal(mat.occlusionTexture.index, mat.pbrMetallicRoughness.metallicRoughnessTexture.index);
});

test('bakeFrom supports multiple high geometries and channel maps (albedo, roughness, metallic, emission, height, objectNormal, position, id)', () => {
  const scene = createAgentScene(highLowBakeRecipe({
    geometries: ['high', 'high-b'],
    maps: ['normal', 'objectNormal', 'height', 'position', 'id', 'albedo', 'roughness', 'metallic', 'emission'],
    resolution: 16,
    cage: 0.5,
    heightRange: [-0.3, 0.3],
    idBy: 'part',
    bleed: 2,
  }));
  const { material } = scene.parts.find(part => part.name === 'low-node');
  assert.ok(material.map, 'albedo bound to map');
  assert.equal(material.map.colorSpace, 'srgb');
  assert.ok(material.normalMap);
  assert.ok(material.metallicRoughnessMap);
  assert.ok(material.emissiveMap);
  assert.ok(material.heightMap);
  assert.ok(material.objectNormalMap);
  assert.ok(material.positionMap);
  assert.ok(material.idMap);
  assert.equal(material.bakedDetail.from, 'high, high-b');
  // Determinism check: rebuilding yields identical bytes.
  const again = createAgentScene(highLowBakeRecipe({
    geometries: ['high', 'high-b'],
    maps: ['normal', 'objectNormal', 'height', 'position', 'id', 'albedo', 'roughness', 'metallic', 'emission'],
    resolution: 16,
    cage: 0.5,
    heightRange: [-0.3, 0.3],
    idBy: 'part',
    bleed: 2,
  }));
  const againMaterial = again.parts.find(part => part.name === 'low-node').material;
  assert.deepEqual(againMaterial.idMap.image.data, material.idMap.image.data);
  assert.deepEqual(againMaterial.heightMap.image.data, material.heightMap.image.data);
});

test('bakeFrom validates multi-high, ORM, channel conflicts and out-of-reach channel-only bakes', () => {
  assert.throws(() => createAgentScene(highLowBakeRecipe({ geometry: 'high', maps: ['orm', 'ao'], resolution: 16 })), /either "orm".*not both/);
  assert.throws(() => createAgentScene(highLowBakeRecipe({ geometry: 'high', maps: ['color', 'albedo'], resolution: 16 })), /either "color".*not both/);
  assert.throws(() => createAgentScene(highLowBakeRecipe({ geometry: 'high', geometries: ['high'], resolution: 16 })), /only one of geometry, geometries, or source/);
  assert.throws(() => createAgentScene(highLowBakeRecipe({ geometries: ['high', 'high'], resolution: 16 })), /listed twice/);
  assert.throws(() => createAgentScene(highLowBakeRecipe({ geometry: 'high', maps: ['height'], resolution: 16, heightRange: [0.5, -0.5] })), /heightRange/);
  assert.throws(() => createAgentScene(highLowBakeRecipe({ geometry: 'high', maps: ['id'], resolution: 16, idBy: 'face' })), /idBy/);
  assert.throws(() => createAgentScene(highLowBakeRecipe({ geometry: 'high', maps: ['orm'], resolution: 16 }, { roughnessMap: 'a'.repeat(64) })), /roughnessMap/);
  assert.throws(() => createAgentScene(highLowBakeRecipe({ geometry: 'high', maps: ['height'], resolution: 16 }, { heightMap: 'a'.repeat(64) })), /heightMap/);
  // Out-of-reach channel-only bake fails with the out-of-reach message.
  const farRecipe = highLowBakeRecipe({ geometry: 'far-high', maps: ['height', 'id'], resolution: 16, cage: 0.05 });
  farRecipe.geometries.push({ id: 'far-high', type: 'mesh', base: { type: 'grid', segments: 2 }, edits: [{ op: 'translate', offset: [0, 10, 0] }] });
  assert.throws(() => createAgentScene(farRecipe), /out of reach/);
});

test('bake-sculpt-to-low operator runs bakeSculptToLowMesh in one scene_apply call and creates a baked low node', () => {
  assert.ok(agentSceneModulesNeeded([{ type: 'operator', name: 'bake-sculpt-to-low', node: 'sculpt' }]).includes('bakeSculpt'));
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'sculpt-high',
        type: 'mesh',
        base: { type: 'icoSphere', subdivisions: 2 },
        edits: [
          { op: 'sculpt', strokes: [{ type: 'inflate', center: [0, 1, 0], radius: 0.8, strength: 0.25 }] },
        ],
      },
    ],
    materials: [{ id: 'clay', color: [0.7, 0.55, 0.45], roughness: 0.6, metallic: 0 }],
    nodes: [{ id: 'statue', geometry: 'sculpt-high', material: 'clay', translation: [1, 0, -2] }],
    camera: { eye: [0, 1, 4], target: [0, 0, 0], fov: 45 },
  });

  const before = scene.exportRecipe();
  const operations = [{
    type: 'operator',
    name: 'bake-sculpt-to-low',
    node: 'statue',
    targetFaces: 80,
    resolution: 32,
    cage: 0.4,
    bleed: 2,
    rays: 4,
    seed: 1,
  }];
  scene.apply(operations, { expectedRevision: scene.revision });
  const exported = scene.exportRecipe();
  const report = describeApplication(before, exported, operations);

  assert.match(report.results[0].changed, /baked sculpt statue to statue-low \(320 -> \d+ tris, 32px, miss /);
  const highNode = exported.nodes.find(node => node.id === 'statue');
  const lowNode = exported.nodes.find(node => node.id === 'statue-low');
  assert.equal(highNode.visible, false, 'high node hidden by default');
  assert.ok(lowNode, 'low node created');
  assert.deepEqual(lowNode.translation, [1, 0, -2]);
  const lowPart = scene.parts.find(part => part.name === 'statue-low');
  assert.ok(lowPart.geometry.indices.length / 3 < 320, 'low mesh has fewer triangles than high');
  assert.ok(lowPart.material.normalMap, 'baked normal map bound');
  assert.ok(lowPart.material.occlusionMap, 'baked AO map bound');
  assert.ok(lowPart.material.curvatureMap, 'baked curvature map bound');
});

test('bake-sculpt-to-low supports explicit lowGeometry, ORM maps, hideHigh false, and validates bad inputs', () => {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'high', type: 'mesh', base: { type: 'icoSphere', subdivisions: 2 }, edits: [{ op: 'sculpt', strokes: [{ type: 'inflate', center: [0, 1, 0], radius: 0.9, strength: 0.2 }] }] },
      { id: 'cage-low', type: 'mesh', base: { type: 'icoSphere', subdivisions: 1 } },
    ],
    materials: [{ id: 'clay', color: [0.5, 0.5, 0.5], roughness: 0.4, metallic: 0.2 }],
    nodes: [{ id: 'hero', geometry: 'high', material: 'clay' }],
    camera: { eye: [0, 1, 4], target: [0, 0, 0], fov: 45 },
  });

  // Invalid inputs reject cleanly and leave revision unchanged.
  assert.throws(() => scene.apply([{ type: 'operator', name: 'bake-sculpt-to-low', node: 'missing' }], { expectedRevision: scene.revision }), /bake-sculpt-to-low\.node/);
  assert.throws(() => scene.apply([{ type: 'operator', name: 'bake-sculpt-to-low', node: 'hero', lowGeometry: 'cage-low', targetFaces: 40 }], { expectedRevision: scene.revision }), /targetFaces/);
  assert.throws(() => scene.apply([{ type: 'operator', name: 'bake-sculpt-to-low', node: 'hero', lowGeometry: 'high' }], { expectedRevision: scene.revision }), /different from the high geometry/);
  assert.throws(() => scene.apply([{ type: 'operator', name: 'bake-sculpt-to-low', node: 'hero', lowNode: 'hero' }], { expectedRevision: scene.revision }), /already exists/);
  assert.throws(() => scene.apply([{ type: 'operator', name: 'bake-sculpt-to-low', node: 'hero', hideHigh: 'yes' }], { expectedRevision: scene.revision }), /true or false/);

  scene.apply([{
    type: 'operator',
    name: 'bake-sculpt-to-low',
    node: 'hero',
    lowGeometry: 'cage-low',
    lowNode: 'hero-game',
    maps: ['normal', 'orm'],
    resolution: 32,
    cage: 0.4,
    rays: 4,
    hideHigh: false,
  }], { expectedRevision: scene.revision });

  const exported = scene.exportRecipe();
  assert.notEqual(exported.nodes.find(node => node.id === 'hero').visible, false, 'high node stays visible when hideHigh is false');
  const gamePart = scene.parts.find(part => part.name === 'hero-game');
  assert.ok(gamePart.material.normalMap);
  assert.ok(gamePart.material.ormMap);
  assert.equal(gamePart.material.occlusionMap.image, gamePart.material.metallicRoughnessMap.image);
});

test('bake-sculpt-to-low handles primitive high geometry, duplicate runs, and invalid lowNode/lowGeometry/node types', () => {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'raw-ico', type: 'cloud', puffs: 6, width: 2, height: 1.5, resolution: 16 },
      { id: 'prim-low', type: 'icoSphere', subdivisions: 1 },
    ],
    materials: [{ id: 'stone', color: [0.6, 0.6, 0.6], roughness: 0.7 }],
    nodes: [
      { id: 'rock', geometry: 'raw-ico', material: 'stone' },
      { id: 'ref-low', geometry: 'prim-low', material: 'stone', translation: [3, 0, 0] },
    ],
    camera: { eye: [0, 1, 5], target: [0, 0, 0], fov: 45 },
  });

  assert.throws(() => scene.apply([{ type: 'operator', name: 'bake-sculpt-to-low', node: '' }], { expectedRevision: scene.revision }), /bake-sculpt-to-low\.node/);
  assert.throws(() => scene.apply([{ type: 'operator', name: 'bake-sculpt-to-low', node: 'rock', lowNode: 'bad id!' }], { expectedRevision: scene.revision }), /bake-sculpt-to-low\.lowNode/);
  assert.throws(() => scene.apply([{ type: 'operator', name: 'bake-sculpt-to-low', node: 'rock', lowGeometry: '' }], { expectedRevision: scene.revision }), /bake-sculpt-to-low\.lowGeometry/);
  assert.throws(() => scene.apply([{ type: 'operator', name: 'bake-sculpt-to-low', node: 'rock', lowGeometry: 'no-such' }], { expectedRevision: scene.revision }), /bake-sculpt-to-low\.lowGeometry/);

  // First run wraps primitive high geometry and creates rock-low.
  scene.apply([{
    type: 'operator', name: 'bake-sculpt-to-low', node: 'rock',
    targetFaces: 80, resolution: 16, cage: 0.4, rays: 4, hideHigh: false,
  }], { expectedRevision: scene.revision });
  // Second run on the same node exercises uniqueId suffixing and shared primitive lowGeometry UV unwrapping.
  scene.apply([{
    type: 'operator', name: 'bake-sculpt-to-low', node: 'rock',
    lowGeometry: 'prim-low', resolution: 16, cage: 0.4, rays: 4, hideHigh: false,
  }], { expectedRevision: scene.revision });

  const exported = scene.exportRecipe();
  assert.ok(exported.nodes.some(node => node.id === 'rock-low'));
  assert.ok(exported.nodes.some(node => node.id === 'rock-low-2'));
  assert.ok(exported.geometries.some(geometry => geometry.id === 'prim-low-uv'));
  // Replay report fallback when summary cache has already been drained.
  const fallback = describeApplication(exported, exported, [{ type: 'operator', name: 'bake-sculpt-to-low', node: 'rock' }]);
  assert.match(fallback.results[0].changed, /baked sculpt rock to rock-low/);
});

test('export variants validate inline PBR fields, limits, and resolve pattern and bakeFrom materials', () => {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'high', type: 'mesh', base: { type: 'grid', segments: 10 }, stack: [{ op: 'wave', height: 0.2, width: 0.4, narrowness: 1 }] },
      { id: 'low', type: 'grid', segments: 1 },
    ],
    materials: [
      { id: 'base', color: [0.5, 0.5, 0.5], roughness: 0.5 },
      { id: 'striped', color: [0.8, 0.8, 0.8], pattern: { type: 'bricks' } },
      { id: 'baked', color: [0.7, 0.7, 0.7], bakeFrom: { geometry: 'high', maps: ['normal'], resolution: 16, cage: 0.5 } },
    ],
    nodes: [
      { id: 'high-node', geometry: 'high', material: 'base', visible: false },
      { id: 'panel', geometry: 'low', material: 'base' },
    ],
    camera: { eye: [0, 2, 3], target: [0, 0, 0], fov: 45 },
  });

  const resolved = resolveSceneExportVariants([
    { name: 'Pattern', materials: { panel: 'striped' } },
    { name: 'Baked', materials: { panel: 'baked' } },
    {
      name: 'InlineFull',
      materials: {
        panel: {
          color: [0.2, 0.4, 0.8], roughness: 0.3, metallic: 0.1, emission: 0.5, emissiveColor: [0.1, 0.2, 0.4],
          doubleSided: true, alphaMode: 'opaque', ior: 1.5, clearcoat: 0.5,
        },
      },
    },
  ], {
    parts: scene.parts,
    resolveMaterial: (id, part) => scene.resolveExportMaterial(id, part),
    materialIds: scene.exportMaterialIds(),
  });
  assert.equal(resolved.length, 3);
  assert.ok(resolved[0].materials.panel.map, 'pattern material resolved with texture');
  assert.ok(resolved[1].materials.panel.normalMap, 'bakeFrom material resolved with baked normal map');
  assert.equal(resolved[2].materials.panel.doubleSided, true);

  // Exercise all boundary validation errors on normalizeExportVariants.
  assert.throws(() => normalizeExportVariants(Array.from({ length: 17 }, (_, index) => ({ name: `v${index}`, materials: { panel: 'base' } }))), /at most 16/);
  assert.throws(() => normalizeExportVariants(['not-an-object']), /must be \{ name, materials \}/);
  assert.throws(() => normalizeExportVariants([{ name: 'Extra', materials: { panel: 'base' }, extra: 1 }]), /only name and materials/);
  assert.throws(() => normalizeExportVariants([{ name: '', materials: { panel: 'base' } }]), /1 to 128 characters/);
  assert.throws(() => normalizeExportVariants([{ name: 'Empty', materials: {} }]), /non-empty materials map/);
  assert.throws(() => normalizeExportVariants([{ name: 'BadVal', materials: { panel: 42 } }]), /material record/);
  assert.throws(() => normalizeExportVariants([{ name: 'BadColor', materials: { panel: { color: [2, 0, 0] } } }]), /color/);
  assert.throws(() => normalizeExportVariants([{ name: 'BadRough', materials: { panel: { roughness: 2 } } }]), /roughness/);
  assert.throws(() => normalizeExportVariants([{ name: 'BadBool', materials: { panel: { doubleSided: 'yes' } } }]), /true or false/);
  assert.throws(() => normalizeExportVariants([{ name: 'BadAlpha', materials: { panel: { alphaMode: 'invalid' } } }]), /alphaMode/);
  assert.throws(() => normalizeExportVariants([{ name: 'BadIor', materials: { panel: { ior: 9 } } }]), /ior/);
  assert.throws(() => normalizeExportVariants([{ name: 'BadStr', materials: { panel: '' } }]), /non-empty string/);
});

test('glTF material variants resolve scene material IDs, part names, inline records, and recipe.output.variants into KHR_materials_variants', () => {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'cube', type: 'box', bevel: 0 }],
    materials: [
      { id: 'red', color: [0.85, 0.1, 0.1], roughness: 0.3, metallic: 0 },
      { id: 'blue', color: [0.1, 0.25, 0.9], roughness: 0.2, metallic: 0.8 },
    ],
    nodes: [
      { id: 'body', geometry: 'cube', material: 'red' },
      { id: 'trim', geometry: 'cube', material: 'blue', translation: [2, 0, 0] },
    ],
    output: {
      variants: [
        { name: 'Cobalt', materials: { body: 'blue' } },
        { name: 'Swapped', materials: { body: 'trim', trim: { color: [0.95, 0.8, 0.2], metallic: 1, roughness: 0.15 } } },
      ],
    },
    camera: { eye: [0, 2, 5], target: [0, 0, 0], fov: 45 },
  });

  const exportedRecipe = scene.exportRecipe();
  assert.equal(exportedRecipe.output.variants.length, 2);
  const resolved = resolveSceneExportVariants(exportedRecipe.output.variants, {
    parts: scene.parts,
    resolveMaterial: (materialId, part) => scene.resolveExportMaterial(materialId, part),
    materialIds: scene.exportMaterialIds(),
  });
  const glb = decodeGlbJson(exportGlb(scene.parts, { variants: resolved }));
  assert.ok(glb.extensionsUsed.includes('KHR_materials_variants'));
  assert.deepEqual(glb.extensions.KHR_materials_variants.variants, [{ name: 'Cobalt' }, { name: 'Swapped' }]);
  const bodyMesh = glb.meshes[glb.nodes.find(node => node.name === 'body').mesh];
  assert.ok(bodyMesh.primitives[0].extensions.KHR_materials_variants.mappings.length >= 1);

  // Validation: non-GLB formats refuse variants; unknown parts/materials and invalid records fail with actionable messages.
  assert.throws(() => checkExportFormatOptions({ format: 'obj', variants: exportedRecipe.output.variants }), /format glb only/);
  assert.throws(() => normalizeExportVariants([]), /non-empty array/);
  assert.throws(() => normalizeExportVariants([{ name: 'A', materials: { body: 'blue' } }, { name: 'A', materials: { body: 'red' } }]), /twice/);
  assert.throws(() => normalizeExportVariants([{ name: 'Bad', materials: { body: { bogusField: 1 } } }]), /bogusField/);
  assert.throws(() => resolveSceneExportVariants([{ name: 'MissingNode', materials: { ghost: 'blue' } }], {
    parts: scene.parts,
    resolveMaterial: (id, part) => scene.resolveExportMaterial(id, part),
    materialIds: scene.exportMaterialIds(),
  }), /not an exported part/);
  assert.throws(() => resolveSceneExportVariants([{ name: 'MissingMat', materials: { body: 'unknown-mat' } }], {
    parts: scene.parts,
    resolveMaterial: (id, part) => scene.resolveExportMaterial(id, part),
    materialIds: scene.exportMaterialIds(),
  }), /neither a scene material ID nor a part name/);
});

test('mesh_inspect uvOverlap checks scene geometries and --assets mesh files before a bake', async context => {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'clean', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'uv_unwrap' }] },
      { id: 'stacked', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [{ op: 'uv_project', mode: 'cube', pack: false }] },
    ],
    materials: [{ id: 'm', color: [0.6, 0.6, 0.6] }],
    nodes: [
      { id: 'a', geometry: 'clean', material: 'm' },
      { id: 'b', geometry: 'stacked', material: 'm', translation: [2, 0, 0] },
    ],
    camera: { eye: [0, 2, 5], target: [0, 0, 0], fov: 45 },
  });

  // Default inspect omits uvOverlap so typical result bytes stay unchanged.
  const plain = scene.inspectMeshes({ geometries: ['clean'] });
  assert.equal(plain.meshes[0].uvOverlap, undefined);

  const cleanCheck = scene.inspectMeshes({ geometries: ['clean'], uvOverlap: true });
  assert.equal(cleanCheck.meshes[0].uvOverlap.ok, true);
  assert.equal(cleanCheck.meshes[0].uvOverlap.counts.overlappingPairs, 0);

  const stackedCheck = scene.inspectMeshes({ geometries: ['stacked'], uvOverlap: { limit: 10, tolerance: 1e-5 } });
  assert.equal(stackedCheck.meshes[0].uvOverlap.ok, false);
  assert.ok(stackedCheck.meshes[0].uvOverlap.counts.overlappingPairs > 0);
  assert.ok(stackedCheck.meshes[0].uvOverlap.overlapArea > 0);

  assert.throws(() => scene.inspectMeshes({ geometries: ['clean'], uvOverlap: 'yes' }), /uvOverlap/);

  // Asset file UV overlap inspection inside --assets: no-UV file refuses cleanly; stacked-UV GLB reports overlaps; clean-UV GLB passes.
  const root = await mkdtemp(join(tmpdir(), 'crucible-4198-'));
  const assets = join(root, 'assets');
  await mkdir(assets, { recursive: true });
  context.after(() => rm(root, { recursive: true, force: true }));
  const plainGlb = exportGlb([{ name: 'cube', geometry: box(0), matrix: IDENTITY, material: { color: [0.5, 0.5, 0.5], roughness: 0.5, metallic: 0 } }]);
  await writeFile(join(assets, 'no-uv.glb'), Buffer.from(plainGlb));
  await assert.rejects(() => inspectAssetMeshFile({ assetRoot: assets, file: 'no-uv.glb', uvOverlap: true }), /no corner uv/);

  const stackedPart = scene.parts.find(part => part.name === 'b');
  await writeFile(join(assets, 'stacked.glb'), Buffer.from(exportGlb([stackedPart])));
  const stackedFileReport = await inspectAssetMeshFile({ assetRoot: assets, file: 'stacked.glb', uvOverlap: true });
  assert.equal(stackedFileReport.uvOverlap.ok, false);
  assert.ok(stackedFileReport.uvOverlap.counts.overlappingPairs > 0);

  const cleanPart = scene.parts.find(part => part.name === 'a');
  await writeFile(join(assets, 'clean.glb'), Buffer.from(exportGlb([cleanPart])));
  const cleanFileReport = await inspectAssetMeshFile({ assetRoot: assets, file: 'clean.glb', uvOverlap: true });
  assert.equal(cleanFileReport.uvOverlap.ok, true);
  assert.equal(cleanFileReport.uvOverlap.counts.overlappingPairs, 0);
});

test('MCP surface exposes uvOverlap, export variants, bakeFrom, bake-sculpt-to-low, and Gap 17 discovery text', async context => {
  const calls = [];
  const sessionId = '00000000-0000-4000-8000-000000000001';
  const runtime = {
    async close() {},
    activeSessionId() {
      return sessionId;
    },
    async capabilities() {
      return { scene: AGENT_SCENE_CAPABILITIES, export: GLB_EXPORT_NOTES, phase: 'idle', availableIn: '0.0.0' };
    },
    async inspectMeshes(input) {
      calls.push({ tool: 'mesh_inspect', input });
      return { revision: 1, meshes: [] };
    },
    async exportGlb(input) {
      calls.push({ tool: 'scene_export_glb', input });
      return { path: 'exports/out.glb', bytes: 128, sha256: '0'.repeat(64), variants: ['Red'] };
    },
  };
  const client = await connectMcp(context, runtime);

  await client.callTool({ name: 'mesh_inspect', arguments: { sessionId, geometry: 'body', uvOverlap: true } });
  assert.equal(calls.at(-1).tool, 'mesh_inspect');
  assert.equal(calls.at(-1).input.uvOverlap, true);

  await client.callTool({
    name: 'scene_export_glb',
    arguments: { sessionId, variants: [{ name: 'Red', materials: { body: 'paint-red' } }] },
  });
  assert.equal(calls.at(-1).tool, 'scene_export_glb');
  assert.deepEqual(calls.at(-1).input.variants, [{ name: 'Red', materials: { body: 'paint-red' } }]);

  const capResult = await client.callTool({
    name: 'scene_capabilities',
    arguments: { topic: ['bakeFrom', 'meshUv', 'meshRetopo', 'meshLods', 'operators', 'export', 'uvOverlap', 'variants'] },
  });
  const answers = capResult.structuredContent.answers;
  assert.match(answers.bakeFrom.value, /orm/);
  assert.match(answers.bakeFrom.value, /bake-sculpt-to-low/);
  assert.match(answers.meshUv.value.uvOverlap, /mesh_inspect uvOverlap/);
  assert.match(answers.meshRetopo.value, /retopo/);
  assert.match(answers.meshLods.value, /lods/);
  assert.ok(answers.operators.value['bake-sculpt-to-low']);
  assert.ok(answers.export.value.writes.some(line => /KHR_materials_variants/.test(line)));
  assert.ok(answers.export.value.writes.some(line => /obj, stl or ply: triangles only/.test(line)));
  assert.equal(answers.uvOverlap.topic, 'meshUv');
  assert.equal(answers.variants.topic, 'export');

  // Verify skill files stay bounded and cover Gap 17 discovery terms.
  const skillRoot = join(process.cwd(), 'skills', 'build-crucible-scene');
  const skillMain = await readFile(join(skillRoot, 'SKILL.md'), 'utf8');
  assert.ok(skillMain.split(/\r?\n/).length <= 100, 'SKILL.md stays <= 100 lines');
  const meshSkill = await readFile(join(skillRoot, 'references', 'mesh-modeling.md'), 'utf8');
  for (const term of ['obj', 'stl', 'bake-sculpt-to-low', 'bakeFrom', 'orm', 'variants', 'uvOverlap', 'lods', 'retopo']) {
    assert.ok(meshSkill.toLowerCase().includes(term.toLowerCase()), `mesh-modeling.md mentions ${term}`);
  }
});
