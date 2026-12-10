import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { collectionTreeOf, createCollectionEdit, deleteCollectionEdit, mountCollectionsPanel, moveNodeEdit, renameCollectionEdit } from '../src/studio-collections-panel.js';
import { createStudioController } from '../src/studio-controller.js';
import { studioIconPath } from '../src/studio-icons.js';
import { byDataset, dispatch, installStudioDom } from './support/studio-dom.mjs';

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

function makeRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'box', type: 'box' }],
    materials: [{ id: 'clay', tag: 'surface', color: [0.6, 0.6, 0.6], roughness: 0.5, metallic: 0 }],
    collections: [{ id: 'props', label: 'Props' }, { id: 'set', label: 'Set' }, { id: 'empty', label: 'Empty' }],
    nodes: [
      { id: 'chair', label: 'Chair', geometry: 'box', material: 'clay', collections: ['props'] },
      { id: 'lamp', label: 'Lamp', geometry: 'box', material: 'clay', collections: ['props', 'set'] },
      { id: 'floor', label: 'Floor', geometry: 'box', material: 'clay', collections: ['set'] },
      { id: 'loose', label: 'Loose', geometry: 'box', material: 'clay' },
    ],
    camera: { eye: [4, 3, 5], target: [0, 0.5, 0], up: [0, 1, 0], fov: 42 },
    environment: { setup: 'studio', lightDirection: [-2, 4, 3], keyIntensity: 1.5 },
  };
}

function mountPanel(testContext, recipe = makeRecipe()) {
  const dom = installStudioDom();
  const controller = createStudioController({ scene: createAgentScene(recipe) });
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });
  const container = dom.document.createElement('div');
  dom.document.body.append(container);
  const errors = [];
  const mount = () => mountCollectionsPanel({
    documentReference: dom.document,
    createElement: makeElement,
    createIcon: makeIcon,
    container,
    controller,
    loadAgentSceneModules,
    selectedNodeIds: () => controller.selectedNodeIds,
    announce: () => {},
    announceError: message => errors.push(message),
  });
  const panel = mount();
  panel.setOpen(true);
  const rows = () => panel.element.querySelectorAll('.crucible-studio-collection-row');
  const rowKeys = () => rows().map(row => row.dataset.rowKey);
  const recipeText = () => JSON.stringify(controller.exportRecipe());
  const node = nodeId => controller.exportRecipe().nodes.find(candidate => candidate.id === nodeId);
  const settle = predicate => dom.settleUntil(predicate);
  return { dom, controller, panel, mount, rows, rowKeys, recipeText, node, errors, settle };
}

function withoutCollections(recipe) {
  const { collections, ...others } = recipe;
  return { ...others, nodes: recipe.nodes.map(({ collections: joined, ...rest }) => rest) };
}

const fullTreeKeys = ['c:props', 'p:props:chair', 'p:props:lamp', 'c:set', 'p:set:lamp', 'p:set:floor', 'c:empty', 'loose', 'p:loose:loose'];

test('the tree lists each collection with its parts, a part in two collections under both, and the rest under No collection', testContext => {
  const ui = mountPanel(testContext);
  assert.deepEqual(ui.rowKeys(), fullTreeKeys);
  assert.equal(byDataset(ui.panel.element, 'collectionCount', 'props').textContent, '2');
  assert.equal(byDataset(ui.panel.element, 'collectionCount', 'empty').textContent, '0');
  assert.equal(byDataset(ui.panel.element, 'collectionCount', 'loose').textContent, '1');
  const tree = collectionTreeOf(makeRecipe());
  assert.deepEqual(tree.collections.map(collection => collection.members.map(member => member.id)), [['chair', 'lamp'], ['lamp', 'floor'], []]);
  assert.deepEqual(tree.loose.map(member => member.id), ['loose']);
});

test('rows carry tree semantics: role tree, treeitem levels, expanded state and a real fold button', testContext => {
  const ui = mountPanel(testContext);
  const tree = ui.panel.element.querySelector('.crucible-studio-collection-tree');
  assert.equal(tree.getAttribute('role'), 'tree');
  const props = ui.rows()[0];
  assert.equal(props.getAttribute('role'), 'treeitem');
  assert.equal(props.getAttribute('aria-level'), '1');
  assert.equal(props.getAttribute('aria-expanded'), 'true');
  assert.equal(ui.rows()[1].getAttribute('aria-level'), '2');
  const fold = byDataset(ui.panel.element, 'collectionFold', 'props');
  assert.equal(fold.tagName, 'BUTTON');
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.match(fold.getAttribute('aria-label'), /Collapse Props/);
  assert.equal(byDataset(ui.panel.element, 'collectionsToggle', 'true').getAttribute('aria-expanded'), 'true');
});

test('folding hides the parts of one collection and the fold survives a rebuild and a remount of the same document', testContext => {
  const ui = mountPanel(testContext);
  byDataset(ui.panel.element, 'collectionFold', 'props').click();
  assert.deepEqual(ui.rowKeys(), ['c:props', 'c:set', 'p:set:lamp', 'p:set:floor', 'c:empty', 'loose', 'p:loose:loose']);
  assert.equal(byDataset(ui.panel.element, 'collectionFold', 'props').getAttribute('aria-expanded'), 'false');
  ui.controller.selectNode('floor');
  ui.panel.sync();
  assert.equal(ui.rowKeys()[0], 'c:props');
  assert.equal(ui.rowKeys().includes('p:props:chair'), false);
  const second = ui.mount();
  second.sync();
  assert.equal(second.element.querySelectorAll('.crucible-studio-collection-row')[1].dataset.rowKey, 'c:set');
  assert.equal(JSON.stringify(ui.controller.exportRecipe()).includes('folded'), false, 'fold state never reaches the recipe');
  byDataset(ui.panel.element, 'collectionFold', 'props').click();
  assert.deepEqual(ui.rowKeys(), fullTreeKeys);
});

test('the eye hides and shows a whole collection as one undo step that restores the exact recipe bytes', async testContext => {
  const ui = mountPanel(testContext);
  const original = ui.recipeText();
  byDataset(ui.panel.element, 'collectionVisibility', 'props').click();
  await ui.settle(() => ui.node('chair') && ui.controller.exportRecipe().collections[0].visible === false);
  assert.equal(byDataset(ui.panel.element, 'collectionVisibility', 'props').getAttribute('aria-label'), 'Show collection Props');
  assert.equal(byDataset(ui.panel.element, 'collectionPart', 'chair').dataset.hidden, 'true');
  assert.equal(ui.controller.history.labels.at(-1), 'Hide collection Props');
  ui.controller.undo();
  assert.equal(ui.recipeText(), original);
  byDataset(ui.panel.element, 'collectionVisibility', 'props').click();
  await ui.settle(() => ui.controller.exportRecipe().collections[0].visible === false);
  byDataset(ui.panel.element, 'collectionVisibility', 'props').click();
  await ui.settle(() => ui.controller.exportRecipe().collections[0].visible !== false);
  assert.equal(ui.recipeText(), original);
  ui.controller.undo();
  assert.equal(ui.controller.exportRecipe().collections[0].visible, false);
});

test('a collection has no lock and no parent: its row carries an eye and a menu button only', testContext => {
  const ui = mountPanel(testContext);
  const props = ui.rows()[0];
  assert.equal(props.querySelectorAll('.crucible-studio-tree-lock').length, 0);
  assert.equal(props.draggable, undefined);
  assert.equal(ui.rows()[1].querySelectorAll('.crucible-studio-tree-lock').length, 1);
});

test('double click renames in place: Enter commits as one step, Escape cancels, a taken name is refused', async testContext => {
  const ui = mountPanel(testContext);
  const original = ui.recipeText();
  dispatch(byDataset(ui.panel.element, 'collectionName', 'props'), 'dblclick');
  let input = ui.panel.element.querySelector('.crucible-studio-name-input');
  assert.ok(input, 'the field opens over the name');
  input.value = 'Set';
  dispatch(input, 'input');
  assert.match(ui.panel.element.querySelector('.crucible-studio-name-error-text').textContent, /already exists/);
  dispatch(input, 'keydown', { key: 'Escape' });
  assert.equal(ui.panel.element.querySelector('.crucible-studio-name-input'), null);
  assert.equal(ui.recipeText(), original);

  dispatch(byDataset(ui.panel.element, 'collectionName', 'props'), 'dblclick');
  input = ui.panel.element.querySelector('.crucible-studio-name-input');
  input.value = 'Furniture';
  dispatch(input, 'input');
  dispatch(input, 'keydown', { key: 'Enter' });
  await ui.settle(() => ui.controller.exportRecipe().collections[0].label === 'Furniture');
  assert.equal(ui.controller.history.labels.at(-1), 'Rename collection Props to Furniture');
  assert.equal(ui.controller.exportRecipe().collections[0].id, 'props', 'the id stays so members keep their place');
  ui.controller.undo();
  assert.equal(ui.recipeText(), original);
});

test('F2 on a collection opens the rename field', testContext => {
  const ui = mountPanel(testContext);
  const name = byDataset(ui.panel.element, 'collectionName', 'set');
  name.focus();
  dispatch(name, 'keydown', { key: 'F2' });
  assert.ok(ui.panel.element.querySelector('.crucible-studio-name-input'));
});

test('New collection adds a uniquely named collection and opens its name for typing', async testContext => {
  const ui = mountPanel(testContext, withoutCollections(makeRecipe()));
  assert.equal(ui.panel.element.querySelector('.crucible-studio-collection-tree').hidden, true);
  byDataset(ui.panel.element, 'collectionAdd', 'true').click();
  await ui.settle(() => ui.controller.exportRecipe().collections?.length === 1);
  assert.deepEqual(ui.controller.exportRecipe().collections, [{ id: 'collection', label: 'Collection', visible: true }]);
  assert.ok(ui.panel.element.querySelector('.crucible-studio-name-input'));
  dispatch(ui.panel.element.querySelector('.crucible-studio-name-input'), 'keydown', { key: 'Escape' });
  byDataset(ui.panel.element, 'collectionAdd', 'true').click();
  await ui.settle(() => ui.controller.exportRecipe().collections?.length === 2);
  assert.equal(ui.controller.exportRecipe().collections[1].label, 'Collection 2');
  assert.equal(ui.controller.history.labels.at(-1), 'Create collection Collection 2');
});

test('deleting an empty collection and deleting with release are one step each, and a collection with parts is refused plainly', async testContext => {
  const ui = mountPanel(testContext);
  assert.throws(() => deleteCollectionEdit(ui.controller.exportRecipe(), 'props'), /still holds 2 parts/);
  const original = ui.recipeText();
  byDataset(ui.panel.element, 'rowMenu', 'c:empty').click();
  const emptyItems = ui.panel.element.querySelector('.crucible-studio-collection-menu').children;
  assert.deepEqual(emptyItems.map(item => item.textContent), ['Rename Empty', 'Delete Empty']);
  emptyItems[1].click();
  await ui.settle(() => ui.controller.exportRecipe().collections.length === 2);
  assert.equal(ui.controller.history.labels.at(-1), 'Delete collection Empty');
  ui.controller.undo();
  assert.deepEqual(ui.controller.exportRecipe(), JSON.parse(original));

  byDataset(ui.panel.element, 'rowMenu', 'c:props').click();
  const items = ui.panel.element.querySelector('.crucible-studio-collection-menu').children;
  assert.equal(items[1].textContent, 'Delete Props and release 2 parts');
  items[1].click();
  await ui.settle(() => ui.controller.exportRecipe().collections.length === 2);
  assert.equal(ui.node('chair').collections, undefined);
  assert.deepEqual(ui.node('lamp').collections, ['set']);
  assert.equal(ui.controller.history.labels.at(-1), 'Delete collection Props and release 2 parts');
  ui.controller.undo();
  assert.deepEqual(ui.controller.exportRecipe(), JSON.parse(original));
});

test('a part moves by keyboard: M opens its menu, arrows walk it and the item moves the part in one step', async testContext => {
  const ui = mountPanel(testContext);
  const original = ui.recipeText();
  const chair = byDataset(ui.panel.element, 'collectionPart', 'chair');
  chair.focus();
  const event = dispatch(chair, 'keydown', { key: 'm' });
  assert.equal(event.defaultPrevented, true);
  const menu = ui.panel.element.querySelector('.crucible-studio-collection-menu');
  assert.deepEqual(menu.children.map(item => item.textContent), ['Move to Set', 'Also add to Set', 'Move to Empty', 'Also add to Empty', 'Remove from Props']);
  assert.equal(ui.dom.document.activeElement, menu.children[0]);
  dispatch(menu.children[0], 'keydown', { key: 'ArrowDown' });
  assert.equal(ui.dom.document.activeElement, menu.children[1]);
  dispatch(menu.children[1], 'keydown', { key: 'Escape' });
  assert.equal(ui.panel.element.querySelector('.crucible-studio-collection-menu'), null);

  dispatch(byDataset(ui.panel.element, 'collectionPart', 'chair'), 'keydown', { key: 'm' });
  ui.panel.element.querySelector('.crucible-studio-collection-menu').children[0].click();
  await ui.settle(() => ui.node('chair').collections?.[0] === 'set');
  assert.deepEqual(ui.node('chair').collections, ['set']);
  assert.equal(ui.controller.history.labels.at(-1), 'Move Chair into Set');
  ui.controller.undo();
  assert.equal(ui.recipeText(), original);
});

test('dragging a part onto a collection moves it, Alt adds it, and No collection releases it', async testContext => {
  const ui = mountPanel(testContext);
  const dragPart = (nodeId, fromKey) => {
    const row = ui.rows().find(candidate => candidate.dataset.rowKey === fromKey);
    assert.equal(row.draggable, true);
    dispatch(row, 'dragstart', { dataTransfer: { setData() {} } });
    return row;
  };
  dragPart('chair', 'p:props:chair');
  dispatch(byDataset(ui.panel.element, 'collectionId', 'empty'), 'dragover');
  assert.equal(byDataset(ui.panel.element, 'collectionId', 'empty').dataset.dropTarget, 'true');
  dispatch(byDataset(ui.panel.element, 'collectionId', 'empty'), 'drop');
  await ui.settle(() => ui.node('chair').collections?.[0] === 'empty');
  assert.deepEqual(ui.node('chair').collections, ['empty']);

  dragPart('floor', 'p:set:floor');
  dispatch(byDataset(ui.panel.element, 'collectionId', 'props'), 'drop', { altKey: true });
  await ui.settle(() => ui.node('floor').collections.length === 2);
  assert.deepEqual(ui.node('floor').collections, ['set', 'props']);
  assert.equal(ui.controller.history.labels.at(-1), 'Add Floor to Props');

  dragPart('lamp', 'p:props:lamp');
  dispatch(byDataset(ui.panel.element, 'collectionId', 'loose'), 'drop');
  await ui.settle(() => ui.node('lamp').collections.length === 1);
  assert.deepEqual(ui.node('lamp').collections, ['set']);
});

test('a part can join four collections at most, and the refusal says so in the error place', async testContext => {
  const recipe = makeRecipe();
  recipe.collections.push({ id: 'a', label: 'A' }, { id: 'b', label: 'B' });
  recipe.nodes[3].collections = ['props', 'set', 'empty', 'a'];
  const ui = mountPanel(testContext, recipe);
  assert.throws(() => moveNodeEdit(recipe, 'loose', { fromId: 'props', toId: 'b', keep: true }), /already belongs to 4 collections/);
  const row = byDataset(ui.panel.element, 'rowMenu', 'p:props:loose');
  row.click();
  const items = ui.panel.element.querySelector('.crucible-studio-collection-menu').children;
  items.find(item => item.textContent === 'Also add to B').click();
  await ui.settle(() => ui.errors.length > 0);
  assert.match(ui.errors[0], /already belongs to 4 collections/);
  assert.equal(ui.node('loose').collections.length, 4);
});

test('a name another collection uses, and a 33rd collection, are refused with a message', () => {
  const recipe = makeRecipe();
  assert.throws(() => renameCollectionEdit(recipe, 'props', ' set '), /A collection named set already exists/);
  const full = { ...recipe, collections: Array.from({ length: 32 }, (_, index) => ({ id: `c${index}` })) };
  assert.throws(() => createCollectionEdit(full), /already has 32 collections/);
});

test('a part in two collections is selected under both rows, and a row click selects the same part as the viewport', testContext => {
  const ui = mountPanel(testContext);
  const lampRows = () => ui.rows().filter(row => row.dataset.nodeId === 'lamp');
  assert.equal(lampRows().length, 2);
  dispatch(lampRows()[1].children[0], 'click');
  assert.deepEqual(ui.controller.selectedNodeIds, ['lamp']);
  ui.panel.sync();
  assert.deepEqual(lampRows().map(row => row.getAttribute('aria-selected')), ['true', 'true']);
  assert.equal(ui.rows().find(row => row.dataset.nodeId === 'chair').getAttribute('aria-selected'), 'false');
  ui.controller.selectNode('floor');
  ui.panel.sync();
  assert.deepEqual(lampRows().map(row => row.getAttribute('aria-selected')), ['false', 'false']);
  dispatch(byDataset(ui.panel.element, 'collectionName', 'set'), 'click');
  assert.deepEqual([...ui.controller.selectedNodeIds].sort(), ['floor', 'lamp']);
});

test('a part the person locked against agents can still be moved by the person, and an agent edit is refused', async testContext => {
  const recipe = makeRecipe();
  recipe.nodes[0].properties = { locked: true };
  const ui = mountPanel(testContext, recipe);
  const scene = ui.controller.scene;
  assert.throws(() => scene.apply([{ type: 'set-node', id: 'chair', collections: ['set'] }], { expectedRevision: scene.revision, actor: 'agent' }), /locked/);
  dispatch(byDataset(ui.panel.element, 'collectionPart', 'chair'), 'keydown', { key: 'm' });
  ui.panel.element.querySelector('.crucible-studio-collection-menu').children[0].click();
  await ui.settle(() => ui.node('chair').collections?.[0] === 'set');
  assert.deepEqual(ui.node('chair').collections, ['set']);
  assert.equal(ui.node('chair').properties.locked, true);
  assert.deepEqual(ui.errors, []);
});

test('the lock and eye buttons of a part row work as in the Scene list', testContext => {
  const ui = mountPanel(testContext);
  const row = ui.rows()[1];
  row.querySelector('.crucible-studio-tree-lock').click();
  assert.equal(ui.node('chair').properties.locked, true);
});
