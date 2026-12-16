// Per-collection render flags with inheritance, Scene list render toggle column, and nested Collections UI (#4202).
import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { normalizeCollections, unrenderedCollectionIds, inheritedFlagOwner, MAXIMUM_COLLECTION_DEPTH } from '../src/scene-collections.js';
import { rendersInFinal } from '../src/part-display.js';
import { drawFor, partsForTarget } from '../src/part-display-draw.js';
import { recipeForFinalRender } from '../src/render-target-recipe.js';
import { createStudio } from '../src/studio.js';
import { createStudioController } from '../src/studio-controller.js';
import { studioIconPath } from '../src/studio-icons.js';
import {
  collectionTreeOf,
  createCollectionEdit,
  mountCollectionsPanel,
  setCollectionParentEdit,
  toggleCollectionRenderEdit,
} from '../src/studio-collections-panel.js';
import { createNodeRowButtons, nodeRenderStateOf, renderOwnersOf, rowButtonsContextOf } from '../src/studio-lock-toggle.js';
import { byDataset, createFakeRenderer, installStudioDom } from './support/studio-dom.mjs';

const VIEWPORT_BOX = { left: 40, top: 30, width: 800, height: 600, right: 840, bottom: 630 };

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

function makeElement(documentReference, tagName, properties = {}, ...children) {
  const element = documentReference.createElement(tagName);
  for (const [key, value] of Object.entries(properties)) {
    if (key === 'attributes') Object.entries(value).forEach(([name, attributeValue]) => element.setAttribute(name, String(attributeValue)));
    else if (key === 'dataset') Object.assign(element.dataset, value);
    else element[key] = value;
  }
  element.append(...children);
  return element;
}

function makeIcon(documentReference, iconName) {
  studioIconPath(iconName);
  return documentReference.createElement('span');
}

function mountPanel(testContext, recipe = makeNestedRecipe()) {
  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(recipe) });
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });
  const container = dom.document.createElement('div');
  dom.document.body.append(container);
  const panel = mountCollectionsPanel({
    documentReference: dom.document,
    createElement: makeElement,
    createIcon: makeIcon,
    container,
    controller,
    loadAgentSceneModules,
    selectedNodeIds: () => controller.selectedNodeIds,
    announce: () => {},
    announceError: () => {},
  });
  panel.setOpen(true);
  const rows = () => panel.element.querySelectorAll('.crucible-studio-collection-row');
  return { dom, controller, panel, rows, settle: predicate => dom.settleUntil(predicate) };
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

test('Scene list row buttons include a per-row render toggle column between eye and lock with own/inherited state and one undo step', testContext => {
  const dom = installStudioDom();
  const recipe = makeNestedRecipe({
    collections: [
      { id: 'stage', label: 'Stage', render: false },
      { id: 'lighting', label: 'Lighting', parent: 'stage' },
      { id: 'guides', label: 'Guides', parent: 'lighting' },
      { id: 'hero', label: 'Hero' },
    ],
  });
  const studio = createStudio(dom.container, { recipe, renderer: createFakeRenderer() });
  testContext.after(() => {
    studio.dispose();
    dom.uninstall();
  });
  const root = dom.container.firstElementChild;
  root.querySelector('.crucible-studio-viewport').box = VIEWPORT_BOX;
  studio.renderNow();

  const rowByLabel = label => root.querySelectorAll('.crucible-studio-tree-row')
    .find(row => row.dataset.sceneObject === undefined && row.querySelector('.crucible-studio-tree-label')?.textContent === label);

  const heroRow = rowByLabel('Hero Node');
  assert.equal(heroRow.children[1].className.includes('crucible-studio-tree-eye'), true, 'eye stays at children[1] so rename overlay alignment stays intact');
  assert.equal(heroRow.children[2].className.includes('crucible-studio-tree-render'), true);
  assert.equal(heroRow.children[3].className.includes('crucible-studio-tree-lock'), true);

  const heroRenderButton = heroRow.children[2];
  assert.equal(heroRenderButton.dataset.render, 'on');
  assert.equal(heroRenderButton.getAttribute('aria-pressed'), 'true');
  const beforeRecipe = JSON.stringify(studio.exportRecipe());

  heroRenderButton.click();
  studio.renderNow();
  assert.equal(studio.exportRecipe().nodes.find(node => node.id === 'heroNode').properties?.render, false);
  assert.equal(rowByLabel('Hero Node').children[2].dataset.render, 'own');
  assert.equal(rowByLabel('Hero Node').children[2].getAttribute('aria-pressed'), 'false');

  studio.controller.undo();
  studio.renderNow();
  assert.equal(JSON.stringify(studio.exportRecipe()), beforeRecipe, 'undo restores exact recipe bytes without stale properties keys');

  const guideRenderButton = rowByLabel('Guide Box').children[2];
  assert.equal(guideRenderButton.dataset.render, 'inherited');
  assert.equal(guideRenderButton.getAttribute('aria-disabled'), 'true');
  assert.match(guideRenderButton.getAttribute('title'), /collection Stage has render off/);
  guideRenderButton.click();
  studio.renderNow();
  assert.equal(studio.exportRecipe().nodes.find(node => node.id === 'guideBox').properties, undefined, 'clicking inherited render toggle makes no edit');
});

test('nested Collections panel shows parent indentation, folding, inherited eye/render toggles, and nesting edits in one undo step', async testContext => {
  const ui = mountPanel(testContext);
  const tree = collectionTreeOf(ui.controller.exportRecipe());
  assert.deepEqual(tree.collections.map(item => [item.id, item.depth]), [
    ['stage', 0],
    ['lighting', 1],
    ['guides', 2],
    ['hero', 0],
  ]);

  assert.equal(byDataset(ui.panel.element, 'collectionId', 'stage').getAttribute('aria-level'), '1');
  assert.equal(byDataset(ui.panel.element, 'collectionId', 'lighting').getAttribute('aria-level'), '2');
  assert.equal(byDataset(ui.panel.element, 'collectionId', 'guides').getAttribute('aria-level'), '3');
  assert.equal(byDataset(ui.panel.element, 'collectionPart', 'guideBox').closest('.crucible-studio-collection-row').getAttribute('aria-level'), '4');

  byDataset(ui.panel.element, 'collectionFold', 'stage').click();
  assert.equal(ui.panel.element.querySelector('[data-collection-id="lighting"]'), null, 'folding a parent collection hides nested child collections');
  assert.equal(ui.panel.element.querySelector('[data-collection-part="guideBox"]'), null, 'and hides descendant member parts');
  byDataset(ui.panel.element, 'collectionFold', 'stage').click();
  assert.ok(byDataset(ui.panel.element, 'collectionId', 'guides'));

  const original = JSON.stringify(ui.controller.exportRecipe());
  byDataset(ui.panel.element, 'collectionRender', 'lighting').click();
  await ui.settle(() => ui.controller.exportRecipe().collections[1].render === false);
  assert.equal(ui.controller.history.labels.at(-1), 'Skip collection Lighting in renders');
  const childRenderButton = byDataset(ui.panel.element, 'collectionRender', 'guides');
  assert.equal(childRenderButton.dataset.render, 'inherited');
  assert.equal(childRenderButton.getAttribute('aria-disabled'), 'true');
  assert.match(childRenderButton.getAttribute('title'), /collection Lighting has render off/);

  const memberRow = byDataset(ui.panel.element, 'collectionPart', 'guideBox').closest('.crucible-studio-collection-row');
  assert.equal(memberRow.querySelector('.crucible-studio-tree-render').dataset.render, 'inherited');

  ui.controller.undo();
  await ui.settle(() => JSON.stringify(ui.controller.exportRecipe()) === original);

  const reparent = setCollectionParentEdit(ui.controller.exportRecipe(), 'hero', 'guides');
  assert.equal(reparent.label, 'Move collection Hero under Guides');
  assert.throws(() => setCollectionParentEdit(ui.controller.exportRecipe(), 'stage', 'guides'), /inside itself or a child/);

  byDataset(ui.panel.element, 'rowMenu', JSON.stringify(['collection', 'hero'])).click();
  const moveUnderGuides = [...ui.panel.element.querySelector('.crucible-studio-collection-menu').children]
    .find(item => item.textContent === 'Move Hero under Guides');
  assert.ok(moveUnderGuides);
  moveUnderGuides.click();
  await ui.settle(() => ui.controller.exportRecipe().collections.find(item => item.id === 'hero')?.parent === 'guides');
  assert.equal(byDataset(ui.panel.element, 'collectionId', 'hero').getAttribute('aria-level'), '4');

  byDataset(ui.panel.element, 'rowMenu', JSON.stringify(['collection', 'hero'])).click();
  const moveTop = [...ui.panel.element.querySelector('.crucible-studio-collection-menu').children]
    .find(item => item.textContent === 'Move Hero to top level');
  assert.ok(moveTop);
  moveTop.click();
  await ui.settle(() => ui.controller.exportRecipe().collections.find(item => item.id === 'hero')?.parent === undefined);

  const maxChain = Array.from({ length: MAXIMUM_COLLECTION_DEPTH }, (_, index) => ({
    id: `d${index}`,
    ...(index > 0 ? { parent: `d${index - 1}` } : {}),
  }));
  assert.throws(
    () => createCollectionEdit({ collections: maxChain, nodes: [] }, { parentId: `d${MAXIMUM_COLLECTION_DEPTH - 1}` }),
    /at most 8 levels deep/,
  );

  const context = rowButtonsContextOf(ui.controller.exportRecipe());
  assert.equal(nodeRenderStateOf({ id: 'heroNode' }, context.renderOwners), 'on');
  assert.equal(renderOwnersOf({ collections: [], nodes: [] }).size, 0);
  const buttons = createNodeRowButtons({
    documentReference: ui.dom.document,
    createIconButton: (documentReference, iconName, label, properties) => {
      studioIconPath(iconName);
      return makeElement(documentReference, 'button', properties);
    },
    controller: ui.controller,
    node: { id: 'heroNode' },
    ...context,
  });
  assert.equal(buttons.length, 3);
});
