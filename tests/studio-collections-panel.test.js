import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadAgentSceneModules } from '../src/agent-scene.js';
import { collectionTreeOf, createCollectionEdit, deleteCollectionEdit, mountCollectionsPanel, moveNodeEdit, moveNodesEdit, renameCollectionEdit, targetNodeIdsOf } from '../src/studio-collections-panel.js';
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

// The panel's row keys are opaque; tests read them back into the short names used in the expectations.
function readableKey(rowKey) {
  const [kind, first, second] = JSON.parse(rowKey);
  if (kind === 'collection') return `c:${first}`;
  if (kind === 'part') return `p:${first ?? 'loose'}:${second}`;
  return 'loose';
}
const keyOf = (kind, first, second) => JSON.stringify(kind === 'c' ? ['collection', first] : kind === 'p' ? ['part', first, second] : ['loose']);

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
  const rowKeys = () => rows().map(row => readableKey(row.dataset.rowKey));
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
  assert.equal(byDataset(ui.panel.element, 'looseCount', 'true').textContent, '1');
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
  assert.equal(readableKey(second.element.querySelectorAll('.crucible-studio-collection-row')[1].dataset.rowKey), 'c:set');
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
  byDataset(ui.panel.element, 'rowMenu', keyOf('c', 'empty')).click();
  const emptyItems = ui.panel.element.querySelector('.crucible-studio-collection-menu').children;
  assert.deepEqual(emptyItems.map(item => item.textContent), ['Rename Empty', 'Delete Empty', 'New child collection in Empty', 'Move Empty under Props', 'Move Empty under Set']);
  emptyItems[1].click();
  await ui.settle(() => ui.controller.exportRecipe().collections.length === 2);
  assert.equal(ui.controller.history.labels.at(-1), 'Delete collection Empty');
  ui.controller.undo();
  assert.deepEqual(ui.controller.exportRecipe(), JSON.parse(original));

  byDataset(ui.panel.element, 'rowMenu', keyOf('c', 'props')).click();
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
    const row = ui.rows().find(candidate => readableKey(candidate.dataset.rowKey) === fromKey);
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
  dispatch(byDataset(ui.panel.element, 'looseGroup', 'true'), 'drop');
  await ui.settle(() => ui.node('lamp').collections.length === 1);
  assert.deepEqual(ui.node('lamp').collections, ['set']);
});

test('a part can join four collections at most, and the refusal says so in the error place', async testContext => {
  const recipe = makeRecipe();
  recipe.collections.push({ id: 'a', label: 'A' }, { id: 'b', label: 'B' });
  recipe.nodes[3].collections = ['props', 'set', 'empty', 'a'];
  const ui = mountPanel(testContext, recipe);
  assert.throws(() => moveNodeEdit(recipe, 'loose', { fromId: 'props', toId: 'b', keep: true }), /already belongs to 4 collections/);
  const row = byDataset(ui.panel.element, 'rowMenu', keyOf('p', 'props', 'loose'));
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

const historyLength = ui => ui.controller.history.labels.length;
const menuItems = ui => ui.panel.element.querySelector('.crucible-studio-collection-menu').children;
const menuItemNamed = (ui, text) => menuItems(ui).find(item => item.textContent === text);

function openMenuOf(ui, key) {
  byDataset(ui.panel.element, 'rowMenu', key).click();
}

async function pickFromMenu(ui, key, text, predicate) {
  openMenuOf(ui, key);
  menuItemNamed(ui, text).click();
  await ui.settle(predicate);
}

test('every action is one history step and its undo restores the exact recipe bytes', async testContext => {
  const ui = mountPanel(testContext);
  const original = ui.recipeText();
  // Undoing a step that removed a part's `collections` key puts the key back as the last key of that part (the scene's own
  // operation order), so those steps compare with sorted keys; every other step must come back byte for byte.
  const sortedKeys = (value, key, found) => (found && typeof found === 'object' && !Array.isArray(found) ? Object.fromEntries(Object.entries(found).sort(([first], [second]) => first.localeCompare(second))) : found);
  const canonical = text => JSON.stringify(JSON.parse(text), sortedKeys);
  const undone = (byteForByte = true) => {
    ui.controller.undo();
    ui.panel.sync();
    if (byteForByte) assert.equal(ui.recipeText(), original);
    else assert.equal(canonical(ui.recipeText()), canonical(original));
  };
  const stepsBefore = historyLength(ui);
  const changed = () => ui.recipeText() !== original;

  byDataset(ui.panel.element, 'collectionAdd', 'true').click();
  await ui.settle(() => ui.controller.exportRecipe().collections.length === 4);
  dispatch(ui.panel.element.querySelector('.crucible-studio-name-input'), 'keydown', { key: 'Escape' });
  assert.equal(historyLength(ui), stepsBefore + 1);
  undone();

  await pickFromMenu(ui, keyOf('p', 'props', 'chair'), 'Move to Set', changed);
  undone();
  await pickFromMenu(ui, keyOf('p', 'props', 'chair'), 'Also add to Set', changed);
  assert.deepEqual(ui.node('chair').collections, ['props', 'set']);
  undone();
  await pickFromMenu(ui, keyOf('c', 'empty'), 'Delete Empty', changed);
  undone();
  byDataset(ui.panel.element, 'collectionVisibility', 'set').click();
  await ui.settle(changed);
  undone();
  await pickFromMenu(ui, keyOf('p', 'props', 'chair'), 'Remove from Props', changed);
  assert.equal(ui.node('chair').collections, undefined);
  undone(false);
  await pickFromMenu(ui, keyOf('c', 'props'), 'Delete Props and release 2 parts', changed);
  undone(false);
  assert.equal(historyLength(ui), stepsBefore + 1, 'each undone step stays as one redo step, never more');
});

test('the 33rd collection is refused with a shown message and no change to the bytes or the history', async testContext => {
  const recipe = makeRecipe();
  recipe.collections = Array.from({ length: 32 }, (_, index) => ({ id: `c${index}`, label: `Group ${index}` }));
  recipe.nodes = recipe.nodes.map(({ collections, ...others }) => others);
  const ui = mountPanel(testContext, recipe);
  const original = ui.recipeText();
  const steps = historyLength(ui);
  byDataset(ui.panel.element, 'collectionAdd', 'true').click();
  await ui.settle(() => ui.errors.length > 0);
  assert.match(ui.errors[0], /already has 32 collections/);
  assert.equal(ui.recipeText(), original);
  assert.equal(historyLength(ui), steps);
  assert.equal(ui.panel.element.querySelector('.crucible-studio-name-input'), null, 'no rename field opens for a collection that was not made');
});

test('a fifth membership is refused from the menu and from a drop, with the message shown and the bytes unchanged', async testContext => {
  const recipe = makeRecipe();
  recipe.collections.push({ id: 'a', label: 'A' }, { id: 'b', label: 'B' });
  recipe.nodes[3].collections = ['props', 'set', 'empty', 'a'];
  const ui = mountPanel(testContext, recipe);
  const original = ui.recipeText();
  const steps = historyLength(ui);
  openMenuOf(ui, keyOf('p', 'props', 'loose'));
  menuItemNamed(ui, 'Also add to B').click();
  await ui.settle(() => ui.errors.length === 1);
  const row = ui.rows().find(candidate => readableKey(candidate.dataset.rowKey) === 'p:props:loose');
  dispatch(row, 'dragstart', { dataTransfer: { setData() {} } });
  dispatch(byDataset(ui.panel.element, 'collectionId', 'b'), 'drop', { altKey: true });
  await ui.settle(() => ui.errors.length === 2);
  assert.match(ui.errors[1], /already belongs to 4 collections/);
  assert.equal(ui.recipeText(), original);
  assert.equal(historyLength(ui), steps);
});

test('Escape in the rename field adds no history entry and changes no bytes', testContext => {
  const ui = mountPanel(testContext);
  const original = ui.recipeText();
  const steps = historyLength(ui);
  dispatch(byDataset(ui.panel.element, 'collectionName', 'props'), 'dblclick');
  const input = ui.panel.element.querySelector('.crucible-studio-name-input');
  input.value = 'Something else';
  dispatch(input, 'input');
  dispatch(input, 'keydown', { key: 'Escape' });
  assert.equal(historyLength(ui), steps);
  assert.equal(ui.recipeText(), original);
});

test('an empty name and a name another collection uses are refused in the field and nothing is committed', async testContext => {
  const ui = mountPanel(testContext);
  const original = ui.recipeText();
  const steps = historyLength(ui);
  for (const attempt of ['', '   ', ' SET ']) {
    dispatch(byDataset(ui.panel.element, 'collectionName', 'props'), 'dblclick');
    const input = ui.panel.element.querySelector('.crucible-studio-name-input');
    input.value = attempt;
    dispatch(input, 'input');
    assert.ok(ui.panel.element.querySelector('.crucible-studio-name-error-text').textContent.length > 0, `"${attempt}" shows why it is refused`);
    dispatch(input, 'keydown', { key: 'Enter' });
    await ui.dom.settleUntil(() => true);
    assert.ok(ui.panel.element.querySelector('.crucible-studio-name-input'), 'the field stays open on a refused name');
    dispatch(ui.panel.element.querySelector('.crucible-studio-name-input'), 'keydown', { key: 'Escape' });
  }
  assert.equal(historyLength(ui), steps);
  assert.equal(ui.recipeText(), original);
});

test('with several parts selected the menu and a drag act on all of them as one step named by the count', async testContext => {
  const ui = mountPanel(testContext);
  const original = ui.recipeText();
  ui.controller.selectNodes(['chair', 'lamp', 'floor']);
  ui.panel.sync();
  assert.deepEqual(targetNodeIdsOf(ui.controller.exportRecipe(), 'chair', ui.controller.selectedNodeIds), ['chair', 'lamp', 'floor']);
  openMenuOf(ui, keyOf('p', 'props', 'chair'));
  assert.deepEqual(Array.from(menuItems(ui)).map(item => item.textContent), ['Move 3 parts to Set', 'Also add 3 parts to Set', 'Move 3 parts to Empty', 'Also add 3 parts to Empty', 'Remove 3 parts from Props']);
  const steps = historyLength(ui);
  menuItemNamed(ui, 'Move 3 parts to Empty').click();
  await ui.settle(() => ui.node('chair').collections?.[0] === 'empty');
  assert.deepEqual(ui.node('lamp').collections, ['set', 'empty']);
  assert.deepEqual(ui.node('floor').collections, ['set', 'empty']);
  assert.equal(ui.controller.history.labels.at(-1), 'Move 3 parts to Empty');
  assert.equal(historyLength(ui), steps + 1);
  ui.controller.undo();
  assert.equal(ui.recipeText(), original);

  ui.panel.sync();
  const dragged = ui.rows().find(candidate => readableKey(candidate.dataset.rowKey) === 'p:props:lamp');
  dispatch(dragged, 'dragstart', { dataTransfer: { setData() {} } });
  dispatch(byDataset(ui.panel.element, 'collectionId', 'empty'), 'drop', { altKey: true });
  await ui.settle(() => ui.node('chair').collections?.includes('empty'));
  assert.equal(ui.controller.history.labels.at(-1), 'Add 3 parts to Empty');
  assert.ok(['chair', 'lamp', 'floor'].every(id => ui.node(id).collections.includes('empty')));
  ui.controller.undo();
  assert.equal(ui.recipeText(), original);
});

test('a part outside the selection is acted on alone, and Remove from reaches the selected parts that are in that collection', async testContext => {
  const ui = mountPanel(testContext);
  ui.controller.selectNodes(['chair', 'lamp']);
  ui.panel.sync();
  await pickFromMenu(ui, keyOf('p', 'set', 'floor'), 'Move to Props', () => ui.node('floor').collections.includes('props'));
  assert.deepEqual(ui.node('floor').collections, ['props']);
  assert.deepEqual(ui.node('chair').collections, ['props'], 'the selected parts stay where they were');
  assert.equal(ui.controller.history.labels.at(-1), 'Move Floor into Props');
  await pickFromMenu(ui, keyOf('p', 'props', 'chair'), 'Remove 2 parts from Props', () => ui.node('chair').collections === undefined);
  assert.deepEqual(ui.node('lamp').collections, ['set']);
  assert.equal(ui.controller.history.labels.at(-1), 'Remove 2 parts from Props');
});

test('one selected part that would pass four collections refuses the whole multi step and shows why', async testContext => {
  const recipe = makeRecipe();
  recipe.collections.push({ id: 'a', label: 'A' }, { id: 'b', label: 'B' });
  recipe.nodes[3].collections = ['props', 'set', 'empty', 'a'];
  const ui = mountPanel(testContext, recipe);
  const original = ui.recipeText();
  const steps = historyLength(ui);
  ui.controller.selectNodes(['chair', 'loose']);
  ui.panel.sync();
  openMenuOf(ui, keyOf('p', 'props', 'chair'));
  menuItemNamed(ui, 'Also add 2 parts to B').click();
  await ui.settle(() => ui.errors.length === 1);
  assert.match(ui.errors[0], /Loose already belongs to 4 collections.*No part was changed/);
  assert.equal(ui.recipeText(), original);
  assert.equal(historyLength(ui), steps);
  assert.throws(() => moveNodesEdit(recipe, ['chair', 'loose'], { fromId: 'props', toId: 'b', keep: true }), /No part was changed/);
});

const awkwardIds = { collections: ['a:b', 'say "hi"', '<b>bold</b>', 'sp ace'], nodes: ['n:1', 'q"2', '<n3>', 'n 4'] };

function awkwardRecipe() {
  const recipe = makeRecipe();
  recipe.collections = awkwardIds.collections.map(id => ({ id, label: id }));
  recipe.nodes = awkwardIds.nodes.map((id, index) => ({ id, label: id, geometry: 'box', material: 'clay', ...(index < 3 ? { collections: [awkwardIds.collections[index], awkwardIds.collections[3]] } : {}) }));
  return recipe;
}

test('ids with colons, quotes, angle brackets and spaces build, fold, open menus, move and delete without parsing', async testContext => {
  const ui = mountPanel(testContext, awkwardRecipe());
  assert.equal(ui.rows().length, 12, 'four collections, six memberships, the loose group and its one part');
  for (const [index, id] of awkwardIds.collections.entries()) {
    byDataset(ui.panel.element, 'collectionFold', id).click();
    assert.equal(byDataset(ui.panel.element, 'collectionFold', id).getAttribute('aria-expanded'), 'false', `${id} folds`);
    byDataset(ui.panel.element, 'collectionFold', id).click();
    assert.equal(ui.rows().length, 12, `${id} unfolds again (${index})`);
  }
  const first = awkwardIds.nodes[0];
  const firstCollection = awkwardIds.collections[0];
  await pickFromMenu(ui, keyOf('p', firstCollection, first), `Move to ${awkwardIds.collections[1]}`, () => ui.node(first).collections.includes(awkwardIds.collections[1]));
  assert.deepEqual(ui.node(first).collections, [awkwardIds.collections[3], awkwardIds.collections[1]]);
  const loose = awkwardIds.nodes[3];
  await pickFromMenu(ui, keyOf('p', null, loose), `Move to ${firstCollection}`, () => ui.node(loose).collections?.[0] === firstCollection);
  assert.deepEqual(ui.node(loose).collections, [firstCollection]);
  await pickFromMenu(ui, keyOf('c', awkwardIds.collections[2]), `Delete ${awkwardIds.collections[2]} and release 1 part`, () => ui.controller.exportRecipe().collections.length === 3);
  assert.deepEqual(ui.errors, []);
  assert.equal(ui.rows().filter(row => row.dataset.nodeId === awkwardIds.nodes[2]).length, 1, 'a released part shows once under the loose group');
});

test('a collection named loose folds on its own, apart from the No collection group', testContext => {
  const recipe = makeRecipe();
  recipe.collections.push({ id: 'loose', label: 'Loose things' });
  recipe.nodes[3].collections = ['loose'];
  const ui = mountPanel(testContext, recipe);
  byDataset(ui.panel.element, 'collectionFold', 'loose').click();
  assert.equal(ui.rowKeys().includes('p:loose:loose'), false);
  assert.equal(byDataset(ui.panel.element, 'looseFold', 'true').getAttribute('aria-expanded'), 'true');
  assert.equal(ui.rows().filter(row => row.dataset.looseGroup === 'true').length, 1);
});

test('the fold of a deleted collection is dropped, so an undo brings it back open', async testContext => {
  const ui = mountPanel(testContext);
  byDataset(ui.panel.element, 'collectionFold', 'empty').click();
  assert.equal(byDataset(ui.panel.element, 'collectionFold', 'empty').getAttribute('aria-expanded'), 'false');
  await pickFromMenu(ui, keyOf('c', 'empty'), 'Delete Empty', () => ui.controller.exportRecipe().collections.length === 2);
  ui.controller.undo();
  ui.panel.sync();
  assert.equal(byDataset(ui.panel.element, 'collectionFold', 'empty').getAttribute('aria-expanded'), 'true');
});

test('focus returns to the same logical row after an edit rebuilds the tree', async testContext => {
  const ui = mountPanel(testContext);
  const active = () => ui.dom.document.activeElement;
  const rowOfActive = () => readableKey(active().parentNode.dataset.rowKey);

  const eye = byDataset(ui.panel.element, 'collectionVisibility', 'set');
  eye.focus();
  eye.click();
  await ui.settle(() => ui.controller.exportRecipe().collections[1].visible === false);
  assert.equal(rowOfActive(), 'c:set');
  assert.equal(active().dataset.collectionVisibility, 'set', 'the same button of the same row');

  const chair = byDataset(ui.panel.element, 'collectionPart', 'chair');
  chair.focus();
  dispatch(chair, 'keydown', { key: 'm' });
  menuItemNamed(ui, 'Move to Empty').click();
  await ui.settle(() => ui.node('chair').collections?.[0] === 'empty');
  assert.equal(rowOfActive(), 'p:empty:chair', 'the moved part keeps focus under its new collection');

  const lamp = ui.rows().find(row => readableKey(row.dataset.rowKey) === 'p:props:lamp').children[0];
  lamp.focus();
  dispatch(lamp, 'keydown', { key: 'm' });
  menuItemNamed(ui, 'Remove from Props').click();
  await ui.settle(() => ui.node('lamp').collections.length === 1);
  assert.equal(active().dataset.collectionPart, 'lamp');
  assert.equal(rowOfActive(), 'p:set:lamp');

  dispatch(byDataset(ui.panel.element, 'collectionName', 'empty'), 'dblclick');
  const input = ui.panel.element.querySelector('.crucible-studio-name-input');
  input.value = 'Spare';
  dispatch(input, 'input');
  dispatch(input, 'keydown', { key: 'Enter' });
  await ui.settle(() => ui.controller.exportRecipe().collections[2].label === 'Spare');
  assert.equal(rowOfActive(), 'c:empty', 'the renamed collection row has focus');
});

function chainRecipe() {
  const recipe = makeRecipe();
  recipe.collections = [{ id: 'top', label: 'Top' }, { id: 'mid', label: 'Mid', parent: 'top' }, { id: 'low', label: 'Low', parent: 'mid' }];
  recipe.nodes = recipe.nodes.map(node => ({ ...node, collections: ['low'] }));
  return recipe;
}

function afterDelete(collectionId) {
  const scene = createAgentScene(chainRecipe());
  const edit = deleteCollectionEdit(scene.exportRecipe(), collectionId, { release: true });
  scene.apply(edit.operations, { expectedRevision: scene.revision });
  return scene.exportRecipe().collections;
}

test('deleting a middle collection moves its children up to its own parent and keeps the chain', () => {
  assert.deepEqual(afterDelete('mid'), [{ id: 'top', label: 'Top' }, { id: 'low', label: 'Low', parent: 'top' }]);
});

test('deleting a top-level parent makes its children top-level', () => {
  assert.deepEqual(afterDelete('top'), [{ id: 'mid', label: 'Mid' }, { id: 'low', label: 'Low', parent: 'mid' }]);
});

test('a raw set-collections that drops a parent is still refused and names the child', () => {
  const scene = createAgentScene(chainRecipe());
  const kept = scene.exportRecipe().collections.filter(record => record.id !== 'mid');
  assert.throws(() => scene.apply([{ type: 'set-collections', collections: kept }], { expectedRevision: scene.revision }), /collections\.low\.parent.*mid/s);
});
