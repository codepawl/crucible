import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { createAgentScene, loadAllAgentSceneModules } from '../src/agent-scene.js';
import { createAgentAssetScene } from '../src/agent-asset.js';
import { bakeHighToLowMaps, bakeHighToLowMapsAsync } from '../src/mesh-map-bake.js';
import { exportGlb } from '../src/export.js';
import { parseGltf } from '../src/gltf.js';

await loadAllAgentSceneModules();

const ASSET_ID = 'cd'.repeat(32);
const COLOR_IMAGE_ID = '12'.repeat(32);

function makeCheckerImage(size = 8) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const offset = (row * size + col) * 4;
      const rightHalf = col >= size / 2;
      const topHalf = row >= size / 2;
      data[offset] = rightHalf ? 220 : 30;
      data[offset + 1] = topHalf ? 200 : 40;
      data[offset + 2] = rightHalf === topHalf ? 180 : 20;
      data[offset + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

function makeBumpyGrid(segments = 8, amplitude = 0.08) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const stride = segments + 1;
  for (let row = 0; row <= segments; row++) {
    for (let col = 0; col <= segments; col++) {
      const u = col / segments;
      const v = row / segments;
      const x = u * 2 - 1;
      const y = v * 2 - 1;
      const z = amplitude * Math.sin(u * Math.PI * 2) * Math.cos(v * Math.PI * 2);
      const dzdx = amplitude * Math.PI * Math.cos(u * Math.PI * 2) * Math.cos(v * Math.PI * 2);
      const dzdy = -amplitude * Math.PI * Math.sin(u * Math.PI * 2) * Math.sin(v * Math.PI * 2);
      const length = Math.hypot(-dzdx, -dzdy, 1);
      positions.push(x, y, z);
      normals.push(-dzdx / length, -dzdy / length, 1 / length);
      uvs.push(u, v);
    }
  }
  for (let row = 0; row < segments; row++) {
    for (let col = 0; col < segments; col++) {
      const bottomLeft = row * stride + col;
      const bottomRight = bottomLeft + 1;
      const topRight = bottomLeft + stride + 1;
      const topLeft = bottomLeft + stride;
      indices.push(bottomLeft, bottomRight, topRight, bottomLeft, topRight, topLeft);
    }
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    uvs: Float32Array.from(uvs),
    indices: Uint32Array.from(indices),
  };
}

function makeFlatQuad(uvs) {
  return {
    positions: Float32Array.from([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
    normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: Float32Array.from(uvs ?? [0, 0, 1, 0, 1, 1, 0, 1]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  };
}

function pixelAt(image, row, col) {
  const offset = (row * image.width + col) * 4;
  return [image.data[offset], image.data[offset + 1], image.data[offset + 2], image.data[offset + 3]];
}

function hasNonFlatNormal(image) {
  for (let offset = 0; offset < image.data.length; offset += 4) {
    if (Math.abs(image.data[offset] - 128) > 2 || Math.abs(image.data[offset + 1] - 128) > 2) return true;
  }
  return false;
}

function parseGlbJson(glbBytes) {
  const view = new DataView(glbBytes.buffer, glbBytes.byteOffset);
  const jsonLength = view.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(glbBytes.subarray(20, 20 + jsonLength)));
}

test('bakeHighToLowMaps carries the high mesh colour texture onto rotated low UVs and matches async CPU bake', async () => {
  // High quad sits at z = 0.05 with upright UVs; low quad sits at z = 0 with UVs rotated 90 degrees.
  const high = {
    positions: Float32Array.from([0, 0, 0.05, 1, 0, 0.05, 1, 1, 0.05, 0, 1, 0.05]),
    uvs: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
    texture: {
      width: 2,
      height: 2,
      data: Uint8Array.from([
        0, 255, 0, 255,
        200, 55, 0, 255,
        80, 175, 0, 255,
        120, 135, 0, 255,
      ]),
    },
  };
  const lowRotated = {
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
    uvs: Float32Array.from([1, 0, 1, 1, 0, 1, 0, 0]),
    indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
  };
  const baked = bakeHighToLowMaps(lowRotated, high, { maps: ['normal', 'color'], resolution: 4, cage: 0.5, bleed: 0 });
  assert.ok(baked.hitTexels === 16);
  assert.deepEqual(pixelAt(baked.color, 0, 0), [80, 175, 0, 255]);
  assert.deepEqual(pixelAt(baked.color, 0, 3), [60, 195, 0, 255]);
  assert.deepEqual(pixelAt(baked.color, 3, 0), [120, 135, 0, 255]);
  assert.deepEqual(pixelAt(baked.color, 3, 3), [140, 115, 0, 255]);

  const asyncBaked = await bakeHighToLowMapsAsync(lowRotated, high, { maps: ['normal', 'color'], resolution: 4, cage: 0.5, bleed: 0 });
  assert.deepEqual(Array.from(asyncBaked.color.data), Array.from(baked.color.data));

  // Missing texture or UVs is refused with an actionable message.
  assert.throws(
    () => bakeHighToLowMaps(lowRotated, { positions: high.positions, indices: high.indices, uvs: high.uvs }, { maps: ['color'], resolution: 4 }),
    /highMesh\.texture/,
  );
  assert.throws(
    () => bakeHighToLowMaps(lowRotated, { positions: high.positions, indices: high.indices, texture: high.texture }, { maps: ['color'], resolution: 4 }),
    /highMesh\.uvs/,
  );
});

test('crucible.scene bakeFrom carries a high mesh colorMap onto the low mesh as sRGB material.map and embeds it in GLB', () => {
  const checker = makeCheckerImage(8);
  const frames = new Map([[COLOR_IMAGE_ID, checker]]);
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'high', type: 'mesh', base: { type: 'grid', segments: 16 }, stack: [{ op: 'wave', height: 2, width: 0.25, narrowness: 1 }] },
      { id: 'low', type: 'grid', segments: 1 },
    ],
    materials: [
      { id: 'high-mat', color: [1, 1, 1], colorMap: COLOR_IMAGE_ID },
      { id: 'low-mat', color: [1, 1, 1], bakeFrom: { geometry: 'high', maps: ['normal', 'color'], resolution: 16 } },
    ],
    nodes: [
      { id: 'high-node', geometry: 'high', material: 'high-mat' },
      { id: 'low-node', geometry: 'low', material: 'low-mat' },
    ],
    camera: { eye: [0, 3, 3], target: [0, 0, 0], fov: 45 },
  };
  const scene = createAgentScene(recipe, {}, { sequenceFrames: frames });
  const lowPart = scene.parts.find(part => part.name === 'low-node');
  assert.equal(lowPart.material.map.colorSpace, 'srgb');
  assert.equal(lowPart.material.map.image.width, 16);
  assert.equal(lowPart.material.normalMap.colorSpace, 'linear');
  assert.ok(hasNonFlatNormal(lowPart.material.normalMap.image));
  assert.deepEqual(lowPart.material.bakedDetail.maps, ['normal', 'color']);
  // Distinct quadrants of the checker survive on the low mesh's baked colour map.
  const bottomLeft = pixelAt(lowPart.material.map.image, 2, 2);
  const topRight = pixelAt(lowPart.material.map.image, 13, 13);
  assert.ok(topRight[0] - bottomLeft[0] > 100, `expected red jump across quadrants: ${bottomLeft} -> ${topRight}`);
  assert.ok(topRight[1] - bottomLeft[1] > 100, `expected green jump across quadrants: ${bottomLeft} -> ${topRight}`);

  const glb = new Uint8Array(exportGlb([lowPart], {}));
  const json = parseGlbJson(glb);
  assert.ok(json.materials[0].pbrMetallicRoughness.baseColorTexture, 'GLB embeds carried baseColorTexture');
  assert.ok(json.materials[0].normalTexture, 'GLB embeds baked normalTexture');

  // Validation guards for color + source in crucible.scene.
  assert.throws(
    () => createAgentScene({
      ...recipe,
      materials: [
        { id: 'high-mat', color: [1, 1, 1] },
        { id: 'low-mat', color: [1, 1, 1], bakeFrom: { geometry: 'high', maps: ['color'], resolution: 16 } },
      ],
    }),
    /colour texture/,
  );
  assert.throws(
    () => createAgentScene({
      ...recipe,
      materials: [
        { id: 'high-mat', color: [1, 1, 1], colorMap: COLOR_IMAGE_ID },
        { id: 'low-mat', color: [1, 1, 1], colorMap: COLOR_IMAGE_ID, bakeFrom: { geometry: 'high', maps: ['color'], resolution: 16 } },
      ],
    }, {}, { sequenceFrames: frames }),
    /colorMap.*bakeFrom already bakes the color map/,
  );
  assert.throws(
    () => createAgentScene({
      ...recipe,
      materials: [
        { id: 'high-mat', color: [1, 1, 1], colorMap: COLOR_IMAGE_ID },
        { id: 'low-mat', color: [1, 1, 1], bakeFrom: { source: true, maps: ['normal'], resolution: 16 } },
      ],
    }, {}, { sequenceFrames: frames }),
    /bakeFrom\.source.*imported source/,
  );
  assert.throws(
    () => createAgentScene({
      ...recipe,
      materials: [
        { id: 'high-mat', color: [1, 1, 1], colorMap: COLOR_IMAGE_ID },
        { id: 'low-mat', color: [1, 1, 1], bakeFrom: { source: true, geometry: 'high', resolution: 16 } },
      ],
    }, {}, { sequenceFrames: frames }),
    /either source: true or geometry, not both/,
  );
  assert.throws(
    () => createAgentScene({
      ...recipe,
      materials: [
        { id: 'high-mat', color: [1, 1, 1], colorMap: COLOR_IMAGE_ID },
        { id: 'low-mat', color: [1, 1, 1], bakeFrom: { source: false, geometry: 'high', resolution: 16 } },
      ],
    }, {}, { sequenceFrames: frames }),
    /bakeFrom\.source/,
  );
});

async function buildTexturedAssetGlb(twoSharedParts = false) {
  const checker = makeCheckerImage(16);
  const sharedMaterial = {
    name: 'SculptMat',
    color: [1, 1, 1],
    metallic: 0,
    roughness: 0.6,
    map: { image: checker, colorSpace: 'srgb' },
  };
  const bumpy = makeBumpyGrid(10, 0.14);
  const parts = [
    { name: 'Sculpt', geometry: bumpy, matrix: mat4.create(), material: sharedMaterial },
  ];
  if (twoSharedParts) {
    const secondMatrix = mat4.fromTranslation(mat4.create(), [4, 0, 0]);
    parts.push({ name: 'Sibling', geometry: makeFlatQuad(), matrix: secondMatrix, material: sharedMaterial });
  }
  const glb = exportGlb(parts, {});
  const parsed = await parseGltf(glb, { textures: false });
  const seen = new Set();
  for (const part of parsed.parts) {
    if (!seen.has(part.material)) {
      seen.add(part.material);
      part.material.map = { image: checker, colorSpace: 'srgb' };
    }
  }
  return parsed;
}

test('an edited imported part bakes normal, ao and carried colour texture from its own source, replays and exports cleanly', async () => {
  const asset = await buildTexturedAssetGlb(true);
  const scene = createAgentAssetScene(asset, { format: 'crucible.asset', schemaVersion: 1, assetId: ASSET_ID });
  const originalPart0 = scene.parts[0];
  const originalPart1 = scene.parts[1];
  const checkpoint = scene.checkpoint();

  // Baking source: true before any edit is rejected atomically.
  const revBefore = scene.revision;
  assert.throws(
    () => scene.apply([{ type: 'set-material', id: 'material-0', bakeFrom: { source: true, maps: ['normal'], resolution: 16 } }], { expectedRevision: revBefore }),
    /edit-mesh/,
  );
  assert.equal(scene.revision, revBefore);
  assert.equal(scene.topologyRevision, 0);

  // Simplify mesh-0 into a coarser mesh with fresh UVs, then bake detail + colour texture from its unedited source.
  scene.apply([
    {
      type: 'edit-mesh',
      geometry: 'mesh-0',
      edits: [
        { op: 'decimate', ratio: 0.2 },
        { op: 'uv_unwrap' },
      ],
    },
    {
      type: 'set-material',
      id: 'material-0',
      bakeFrom: { source: true, maps: ['normal', 'ao', 'color'], resolution: 32, cage: 0.3 },
    },
  ], { expectedRevision: scene.revision });

  const bakedPart = scene.parts[0];
  const siblingPart = scene.parts[1];
  assert.equal(scene.topologyRevision, 1);
  assert.ok(bakedPart.geometry.indices.length < originalPart0.geometry.indices.length, 'mesh-0 was simplified');
  assert.equal(bakedPart.material.normalMap.colorSpace, 'linear');
  assert.ok(hasNonFlatNormal(bakedPart.material.normalMap.image), 'baked normal map captures original bumps');
  assert.equal(bakedPart.material.occlusionMap.colorSpace, 'linear');
  assert.equal(bakedPart.material.map.colorSpace, 'srgb');
  assert.equal(bakedPart.material.map.image.width, 32);
  assert.notEqual(bakedPart.material.map.image, originalPart0.material.map.image, 'carried map is re-baked onto the new UVs');
  assert.equal(bakedPart.material.bakedDetail.from, 'source');
  assert.deepEqual(bakedPart.material.bakedDetail.maps, ['normal', 'ao', 'color']);
  assert.ok(bakedPart.material.bakedDetail.hitTexels > 0);
  // The unedited sibling sharing material-0 keeps the original unedited material untouched.
  assert.equal(siblingPart.material, originalPart1.material);
  assert.equal(siblingPart.material.bakedDetail, undefined);

  // Scalar material edits still read live through the baked material view without rebuilding parts.
  const topologyBeforeScalar = scene.topologyRevision;
  scene.apply([{ type: 'set-material', id: 'material-0', roughness: 0.25 }], { expectedRevision: scene.revision });
  assert.equal(scene.topologyRevision, topologyBeforeScalar);
  assert.equal(scene.parts[0].material.roughness, 0.25);
  assert.equal(scene.parts[0], bakedPart, 'part identity survives scalar material edits');

  // inspectMeshes reports bakedDetail on the edited part.
  const report = scene.inspectMeshes({ geometries: ['mesh-0'] }).meshes[0];
  assert.equal(report.bakedDetail.from, 'source');
  assert.deepEqual(report.bakedDetail.maps, ['normal', 'ao', 'color']);

  // Exported GLB embeds the carried baseColorTexture, normalTexture and occlusionTexture.
  const exportedJson = parseGlbJson(new Uint8Array(exportGlb([bakedPart], {})));
  assert.ok(exportedJson.materials[0].pbrMetallicRoughness.baseColorTexture);
  assert.ok(exportedJson.materials[0].normalTexture);
  assert.ok(exportedJson.materials[0].occlusionTexture);

  // Exported recipe replays deterministically on a fresh decode.
  const exportedRecipe = scene.exportRecipe();
  assert.equal(exportedRecipe.materialOverrides[0].bakeFrom.source, true);
  const replayAsset = await buildTexturedAssetGlb(true);
  const replay = createAgentAssetScene(replayAsset, exportedRecipe);
  assert.deepEqual(Array.from(replay.parts[0].material.normalMap.image.data), Array.from(bakedPart.material.normalMap.image.data));
  assert.deepEqual(Array.from(replay.parts[0].material.map.image.data), Array.from(bakedPart.material.map.image.data));
  replayAsset.dispose();

  // Clearing bakeFrom with null restores the plain material.
  scene.apply([{ type: 'set-material', id: 'material-0', bakeFrom: null }], { expectedRevision: scene.revision });
  assert.equal(scene.parts[0].material.bakedDetail, undefined);
  assert.equal(scene.parts[0].material, originalPart0.material);

  // Explicit geometry id also works on an edited imported part, and unknown mesh ids are refused.
  scene.apply([{ type: 'set-material', id: 'material-0', bakeFrom: { geometry: 'mesh-0', maps: ['normal'], resolution: 16, cage: 0.3 } }], { expectedRevision: scene.revision });
  assert.equal(scene.parts[0].material.bakedDetail.from, 'mesh-0');
  assert.throws(
    () => scene.apply([{ type: 'set-material', id: 'material-0', bakeFrom: { geometry: 'mesh-99', maps: ['normal'], resolution: 16 } }], { expectedRevision: scene.revision }),
    /bakeFrom\.geometry/,
  );

  // Restoring checkpoint undoes both mesh edit and bake cleanly.
  scene.restore(checkpoint, { expectedRevision: scene.revision });
  assert.equal(scene.parts[0].geometry, originalPart0.geometry);
  assert.equal(scene.parts[0].material, originalPart0.material);
  assert.equal(scene.exportRecipe().materialOverrides.length, 0);
  asset.dispose();
});
