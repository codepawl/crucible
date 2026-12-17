// Per-collection render flags with inheritance, Scene list render toggle column, and nested Collections UI (#4202).
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { normalizeCollections, unrenderedCollectionIds, inheritedFlagOwner, MAXIMUM_COLLECTION_DEPTH } from '../src/scene-collections.js';
import { rendersInFinal } from '../src/part-display.js';
import { drawFor, partsForTarget } from '../src/part-display-draw.js';
import { recipeForFinalRender } from '../src/render-target-recipe.js';

function makeNestedRecipe(overrides = {}) {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box', bevel: 0 }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.5, 0.4], roughness: 0.5, metallic: 0 }],
    collections: [
      { id: 'stage', label: 'Stage' },
      { id: 'lighting', label: 'Lighting', parent: 'stage' },
      { id: 'guides', label: 'Guides', parent: 'lighting' },
      { id: 'hero', label: 'Hero' },
    ],
    nodes: [
      { id: 'heroNode', label: 'Hero Node', geometry: 'box', material: 'clay', collections: ['hero'] },
      { id: 'lightProxy', label: 'Light Proxy', geometry: 'box', material: 'clay', translation: [2, 0, 0], collections: ['lighting'] },
      { id: 'guideBox', label: 'Guide Box', geometry: 'box', material: 'clay', translation: [4, 0, 0], collections: ['guides'] },
      { id: 'looseBox', label: 'Loose Box', geometry: 'box', material: 'clay', translation: [-2, 0, 0] },
    ],
    camera: { eye: [4, 3, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 45 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5 },
    ...overrides,
  };
}

test('collection render defaults omitted, accepts boolean, rejects non-boolean, and inherits down parent chains', () => {
  const normalized = normalizeCollections([
    { id: 'root', label: 'Root', render: false },
    { id: 'child', parent: 'root', render: true },
    { id: 'grandchild', parent: 'child' },
    { id: 'sibling', label: 'Sibling' },
  ], []);
  assert.equal('render' in normalized[3], false, 'omitted render stays omitted so existing recipe bytes stay identical');
  assert.equal(normalized[0].render, false);
  assert.equal(normalized[1].render, true);
  const unrendered = unrenderedCollectionIds(normalized);
  assert.deepEqual([...unrendered], ['root', 'child', 'grandchild']);
  assert.equal(inheritedFlagOwner(normalized, 'grandchild', 'render')?.id, 'root');
  assert.equal(inheritedFlagOwner(normalized, 'sibling', 'render'), undefined);
  assert.throws(() => normalizeCollections([{ id: 'bad', render: 'no' }], []), /collections\[0\]\.render.*true or false/);
});

test('deep nesting up to maximum depth inherits unrendered status and compiles collectionRender only when skipped', () => {
  const deepCollections = Array.from({ length: MAXIMUM_COLLECTION_DEPTH }, (_, index) => ({
    id: `c${index}`,
    ...(index === 0 ? { render: false } : { parent: `c${index - 1}` }),
  }));
  const recipe = makeNestedRecipe({
    collections: deepCollections,
    nodes: [
      { id: 'leaf', geometry: 'box', material: 'clay', collections: [`c${MAXIMUM_COLLECTION_DEPTH - 1}`] },
      { id: 'plain', geometry: 'box', material: 'clay', translation: [3, 0, 0] },
    ],
  });
  const scene = createAgentScene(recipe);
  const leafPart = scene.parts.find(part => part.name === 'leaf');
  const plainPart = scene.parts.find(part => part.name === 'plain');
  assert.equal(leafPart.collectionRender, false);
  assert.equal('collectionRender' in plainPart, false, 'rendered parts carry no extra keys');
  assert.equal(drawFor(leafPart, 'render'), 'skip');
  assert.equal(drawFor(leafPart, 'viewport'), 'solid');
  assert.deepEqual(partsForTarget(scene.parts, 'render').filter(part => part.visible !== false).map(part => part.name), ['plain']);
  assert.equal(rendersInFinal(recipe.nodes[0], recipe.collections), false);
  assert.equal(rendersInFinal(recipe.nodes[1], recipe.collections), true);

  scene.apply([{ type: 'set-collections', collections: deepCollections.map(record => (record.id === 'c0' ? { id: 'c0' } : record)) }], { expectedRevision: scene.revision });
  assert.equal('collectionRender' in scene.parts.find(part => part.name === 'leaf'), false, 'part reuse invalidates when collection render changes back to true');
});

test('recipeForFinalRender omits nodes in unrendered collections byte-for-byte with deleted meshes and refuses referenced meshes', () => {
  const recipe = makeNestedRecipe({
    collections: [
      { id: 'stage', label: 'Stage', render: false },
      { id: 'lighting', label: 'Lighting', parent: 'stage' },
      { id: 'guides', label: 'Guides', parent: 'lighting' },
      { id: 'hero', label: 'Hero' },
    ],
    motion: {
      duration: 2,
      tracks: [
        { kind: 'node', id: 'lightProxy', property: 'translation', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [1, 0, 0] }] },
        { kind: 'node', id: 'lightProxy', property: 'opacity', keyframes: [{ time: 0, value: 1 }, { time: 1, value: 0 }] },
      ],
    },
  });
  const finalRecipe = recipeForFinalRender(recipe);
  const skippedNode = finalRecipe.nodes.find(node => node.id === 'lightProxy');
  assert.equal(skippedNode.geometry, undefined, 'unrendered collection member becomes an empty node for final render');
  assert.deepEqual(skippedNode.translation, [2, 0, 0], 'transform stays so children stay placed');
  assert.equal(finalRecipe.motion.tracks.length, 1, 'surface track is dropped while transform track stays');

  const referenced = makeNestedRecipe({
    collections: [{ id: 'guides', render: false }],
    nodes: [
      { id: 'guideBox', geometry: 'box', material: 'clay', collections: ['guides'] },
      { id: 'heroNode', geometry: 'box', material: 'clay', relations: [{ kind: 'attach', to: 'guideBox', side: 'top' }] },
    ],
  });
  assert.throws(() => recipeForFinalRender(referenced), /collection "guides".*set render back to true on "guides"/);
});
