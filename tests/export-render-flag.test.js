// Exports honor node properties.render and inherited collection render: false across GLB, mesh formats, and web packs (#4202).
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { filterGlbRenderOptions } from '../src/export-glb-render.js';
import { exportGlb } from '../src/export.js';
import { exportGlbWithMeshopt } from '../src/export-meshopt.js';
import { exportObj, exportPly, exportStl } from '../src/export-mesh.js';
import { export3mf } from '../src/export-3mf.js';
import { writeMeshExport } from '../src/export-format-options.js';
import { bakeMovingPartTracks } from '../src/glb-export-motion.js';
import { omittedFromGlb } from '../src/glb-export-omissions.js';
import { compileRecipeToPack } from '../src/scene-pack-core.js';
import { decodePack } from '../src/scene-pack-format.js';
import { capturePathTracedOutput } from '../src/studio-export-pipeline.js';
import { createStudio } from '../src/studio.js';
import { parseGltf } from '../src/gltf.js';
import { parseObj, parsePly, parseStl } from '../src/import-mesh.js';
import { createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

function makeMixedRecipe(overrides = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.5, 0.4], roughness: 0.5, metallic: 0 }],
    collections: [
      { id: 'hiddenRender', label: 'Helpers', render: false },
      { id: 'childHelpers', label: 'Sub-helpers', parent: 'hiddenRender' },
      { id: 'visibleRender', label: 'Model' },
    ],
    nodes: [
      { id: 'kept', label: 'Kept', geometry: 'box', material: 'clay', collections: ['visibleRender'] },
      { id: 'ownOff', label: 'Own Off', geometry: 'box', material: 'clay', translation: [3, 0, 0], properties: { render: false } },
      { id: 'colOff', label: 'Collection Off', geometry: 'box', material: 'clay', translation: [6, 0, 0], collections: ['childHelpers'] },
    ],
    camera: { eye: [4, 3, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 45 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5 },
    ...overrides,
  };
}

function makeAllUnrenderedRecipe() {
  return makeMixedRecipe({
    nodes: [
      { id: 'ownOff', geometry: 'box', material: 'clay', properties: { render: false } },
      { id: 'colOff', geometry: 'box', material: 'clay', translation: [2, 0, 0], collections: ['childHelpers'] },
    ],
  });
}

test('exportGlb and exportGlbWithMeshopt skip own and collection render: false parts, remap nodes/clips, and refuse all-skipped', async () => {
  const scene = createAgentScene(makeMixedRecipe());
  const reorderedParts = [scene.parts[1], scene.parts[0], scene.parts[2]];
  const glbBytes = exportGlb(reorderedParts, {
    nodes: [
      { name: 'ownOff', meshIds: ['mesh-0'] },
      { name: 'kept', meshIds: ['mesh-1'] },
      { name: 'colOff', meshIds: ['mesh-2'] },
    ],
    clips: [{
      name: 'anim',
      tracks: [
        { target: 'kept', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 1, 0] }] },
        { target: 'ownOff', property: 'weights', keyframes: [{ time: 0, value: [0] }, { time: 1, value: [1] }] },
      ],
    }],
    variants: [{ name: 'Alt', materials: { kept: { color: [1, 0, 0] }, ownOff: { color: [0, 1, 0] } } }],
  });
  const parsed = await parseGltf(glbBytes);
  assert.deepEqual(parsed.parts.map(part => part.name), ['kept']);

  const encoderModule = await import('meshoptimizer/encoder');
  const encoder = encoderModule.MeshoptEncoder ?? encoderModule.default?.MeshoptEncoder;
  await encoder.ready;
  const meshoptBytes = await exportGlbWithMeshopt(scene.parts, { encoder });
  const parsedMeshopt = await parseGltf(meshoptBytes);
  assert.deepEqual(parsedMeshopt.parts.map(part => part.name), ['kept']);

  const clipNoNodes = exportGlb(scene.parts, {
    clips: [{
      name: 'anim',
      tracks: [
        { target: 'kept', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 1, 0] }] },
        { target: 'colOff', property: 'translation', keyframes: [{ time: 0, value: [6, 0, 0] }, { time: 1, value: [6, 1, 0] }] },
      ],
    }],
  });
  assert.deepEqual((await parseGltf(clipNoNodes)).parts.map(part => part.name), ['kept']);

  const emptyScene = createAgentScene(makeAllUnrenderedRecipe());
  assert.throws(() => exportGlb(emptyScene.parts), /No parts to export as GLB.*render: false/);
  await assert.rejects(() => exportGlbWithMeshopt(emptyScene.parts, { encoder }), /No parts to export as GLB.*render: false/);
});

test('exportObj, exportStl, exportPly, export3mf, and writeMeshExport filter out unrendered parts and throw RangeError when none remain', () => {
  const scene = createAgentScene(makeMixedRecipe());
  const singlePartStlTriangles = parseStl(exportStl([scene.parts[0]])).reduce((total, entry) => total + entry.geometry.indices.length / 3, 0);

  const objResult = exportObj(scene.parts);
  assert.equal(parseObj(objResult.obj).length, 1);
  assert.match(objResult.obj, /^o kept$/m);
  assert.doesNotMatch(objResult.obj, /^o (ownOff|colOff)$/m);

  const stlBytes = exportStl(scene.parts);
  assert.equal(parseStl(stlBytes).reduce((total, entry) => total + entry.geometry.indices.length / 3, 0), singlePartStlTriangles);

  const plyBytes = exportPly(scene.parts);
  assert.equal(parsePly(plyBytes).reduce((total, entry) => total + entry.geometry.indices.length / 3, 0), singlePartStlTriangles);

  const threeMfText = Buffer.from(export3mf(scene.parts)).toString('latin1');
  assert.equal([...threeMfText.matchAll(/<object id=/g)].length, 1);
  assert.match(threeMfText, /name="kept"/);
  assert.doesNotMatch(threeMfText, /name="ownOff"/);

  const written = writeMeshExport({ parts: scene.parts, recipeNodes: scene.exportRecipe().nodes, format: 'stl', unit: 'm', up: 'y', maximumBytes: 1e7 });
  assert.equal(written.parts, 1);
  assert.deepEqual(written.omitted, ['2 unrendered parts']);

  const allOffParts = createAgentScene(makeAllUnrenderedRecipe()).parts;
  assert.throws(() => exportObj(allOffParts), /No parts to export as OBJ.*render: false/);
  assert.throws(() => exportStl(allOffParts), /No parts to export as STL.*render: false/);
  assert.throws(() => exportPly(allOffParts), /No parts to export as PLY.*render: false/);
  assert.throws(() => export3mf(allOffParts), /No parts to export as 3MF.*render: false/);
  assert.throws(
    () => writeMeshExport({ parts: allOffParts, recipeNodes: makeAllUnrenderedRecipe().nodes, format: 'stl', unit: 'm', up: 'y', maximumBytes: 1e7 }),
    /No parts to export as STL.*render: false/,
  );
});

test('compileRecipeToPack, bakeMovingPartTracks, capturePathTracedOutput, and Studio export facts respect render: false', async testContext => {
  const packRecipe = makeMixedRecipe();
  const packBytes = await compileRecipeToPack(packRecipe);
  const decoded = decodePack(packBytes);
  assert.deepEqual(decoded.parts.map(part => part.name), ['kept']);
  await assert.rejects(() => compileRecipeToPack(makeAllUnrenderedRecipe()), /No parts to export as Web Pack.*render: false/);

  const recipe = makeMixedRecipe({
    motion: {
      duration: 1,
      tracks: [
        { kind: 'node', id: 'kept', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [1, 0, 0] }] },
        { kind: 'node', id: 'ownOff', property: 'translation', keyframes: [{ time: 0, value: [3, 0, 0] }, { time: 1, value: [4, 0, 0] }] },
        { kind: 'node', id: 'colOff', property: 'translation', keyframes: [{ time: 0, value: [6, 0, 0] }, { time: 1, value: [7, 0, 0] }] },
      ],
    },
  });
  const scene = createAgentScene(recipe);
  const tracks = bakeMovingPartTracks(scene, recipe.motion);
  assert.deepEqual([...new Set(tracks.map(track => track.target))], ['kept']);
  assert.deepEqual(omittedFromGlb(recipe, { skippedParts: 2 }).slice(0, 1), ['2 unrendered parts']);

  let tracedNames = null;
  await capturePathTracedOutput({
    parts: scene.parts,
    camera: scene.camera,
    output: { width: 4, height: 4 },
    samples: 1,
    oidnDenoise: false,
    loadOidn: async () => null,
    loadPathTracer: async () => ({
      async renderPathTracedImage({ parts }) {
        tracedNames = parts.map(part => part.name);
        return { linear: new Float32Array(4 * 4 * 4), rgba: new Uint8ClampedArray(4 * 4 * 4) };
      },
    }),
  });
  assert.deepEqual(tracedNames, ['kept']);

  const dom = installStudioDom();
  const studio = createStudio(dom.container, { recipe: makeAllUnrenderedRecipe(), renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  root.querySelector('.crucible-studio-viewport').box = VIEWPORT_BOX;
  studio.renderNow();
  assert.throws(() => exportGlb(studio.controller?.scene.parts ?? createAgentScene(studio.exportRecipe()).parts), /render: false/);
});

test('exportGlb resolves variant refs to skipped parts, prunes skipped-only variants, and drops skipped non-hierarchy tracks', async () => {
  const recipe = makeMixedRecipe({
    materials: [
      { id: 'clay', tag: 'surface', color: [0.6, 0.5, 0.4], roughness: 0.5, metallic: 0 },
      { id: 'accent', tag: 'surface', color: [0.1, 0.7, 0.9], roughness: 0.3, metallic: 0.2 },
    ],
    nodes: [
      { id: 'kept', label: 'Kept', geometry: 'box', material: 'clay', collections: ['visibleRender'] },
      { id: 'ownOff', label: 'Own Off', geometry: 'box', material: 'accent', translation: [3, 0, 0], properties: { render: false } },
      { id: 'colOff', label: 'Collection Off', geometry: 'box', material: 'accent', translation: [6, 0, 0], collections: ['childHelpers'] },
    ],
  });
  const scene = createAgentScene(recipe);

  const resolvedRefBytes = exportGlb(scene.parts, {
    variants: [
      { name: 'BorrowSkipped', materials: { kept: 'ownOff', colOff: { color: [1, 0, 0] } } },
      { name: 'SkippedOnly', materials: { ownOff: { color: [0, 1, 0] }, colOff: { color: [0, 0, 1] } } },
    ],
  });
  const parsedResolved = await parseGltf(resolvedRefBytes);
  assert.deepEqual(parsedResolved.parts.map(part => part.name), ['kept']);
  const gltfText = Buffer.from(resolvedRefBytes).toString('utf8');
  assert.match(gltfText, /BorrowSkipped/);
  assert.doesNotMatch(gltfText, /SkippedOnly/);

  const prunedAllVariantsBytes = exportGlb(scene.parts, {
    variants: [{ name: 'SkippedOnly', materials: { ownOff: { color: [0, 1, 0] } } }],
  });
  assert.deepEqual((await parseGltf(prunedAllVariantsBytes)).parts.map(part => part.name), ['kept']);

  const jointOnlyHierarchyBytes = exportGlb(scene.parts, {
    nodes: [{ name: 'Bone', translation: [0, 0, 0] }],
    clips: [{
      name: 'jointAndSkipped',
      tracks: [
        { target: 'Bone', property: 'rotation', keyframes: [{ time: 0, value: [0, 0, 0, 1] }, { time: 1, value: [0, 1, 0, 0] }] },
        { target: 'ownOff', property: 'translation', keyframes: [{ time: 0, value: [3, 0, 0] }, { time: 1, value: [4, 0, 0] }] },
      ],
    }],
  });
  const parsedHierarchy = await parseGltf(jointOnlyHierarchyBytes);
  assert.deepEqual(parsedHierarchy.parts.map(part => part.name), ['kept']);

  const leafMaterial = { color: [0.2, 0.4, 0.6], roughness: 0.5, metallic: 0 };
  const syntheticParts = [
    { name: 'keptA', material: { color: [1, 1, 1] } },
    { name: 'keptB', material: { color: [0, 0, 0] } },
    { name: 'skipHop', properties: { render: false }, material: 'skipLeaf' },
    { name: 'skipLeaf', properties: { render: false }, material: leafMaterial },
    { name: 'skipCycleA', properties: { render: false }, material: 'skipCycleB' },
    { name: 'skipCycleB', properties: { render: false }, material: 'skipCycleA' },
  ];
  const resolvedSynthetic = filterGlbRenderOptions(syntheticParts, {
    variants: [{ name: 'Mixed', materials: { keptA: 'skipHop', keptB: 'keptA', skipLeaf: { color: [1, 0, 0] } } }],
  });
  assert.deepEqual(resolvedSynthetic.options.variants, [
    { name: 'Mixed', materials: { keptA: leafMaterial, keptB: 'keptA' } },
  ]);
  const cycleSafe = filterGlbRenderOptions(syntheticParts, {
    variants: [{ name: 'Cycle', materials: { keptA: 'skipCycleA' } }],
  });
  assert.equal(cycleSafe.options.variants[0].materials.keptA, 'skipCycleA');
});
