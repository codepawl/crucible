import { createNodeRowButtons, lockOwnersOf } from './studio-lock-toggle.js';
import { openNameEditor, validateNodeLabel } from './studio-name-editor.js';
import { registerStudioStyle } from './studio-registry.js';

// The Collections panel (#3895): the recipe's collections as a tree with their member parts, in the Scene dock.
// A collection is { id, label?, visible? } and a part joins up to four of them through its own `collections` list, so the
// tree has one level of collections and a part that joins several shows under each. Collections show as a flat list (their own flags only) and carry no lock.
// Every edit is an ordinary scene operation with no agent actor, so one history step each and no lock ever blocks the person.
// Ids may hold any characters, so a row is found through its own model (a Map), never by reading an id back out of a string.

const MAXIMUM_COLLECTIONS = 32;
const MAXIMUM_NODE_COLLECTIONS = 4;

const nameOfNode = node => node.label ?? node.id;
const nameOfCollection = collection => collection.label ?? collection.id;
const partsText = count => `${count} ${count === 1 ? 'part' : 'parts'}`;

/** The collections with their member nodes in recipe order, and the nodes that are in none. */
export function collectionTreeOf(recipe) {
  const collections = (recipe.collections ?? []).map(record => ({ id: record.id, label: nameOfCollection(record), visible: record.visible !== false, members: [] }));
  const byId = new Map(collections.map(collection => [collection.id, collection]));
  const loose = [];
  for (const node of recipe.nodes) {
    const joined = (node.collections ?? []).filter(id => byId.has(id));
    for (const id of joined) byId.get(id).members.push(node);
    if (joined.length === 0) loose.push(node);
  }
  return { collections, loose };
}

const setCollections = records => ({ type: 'set-collections', collections: records.length > 0 ? records : null });
const setMembership = (node, ids) => ({ type: 'set-node', id: node.id, collections: ids.length > 0 ? ids : null });

function findCollection(recipe, collectionId) {
  const record = (recipe.collections ?? []).find(candidate => candidate.id === collectionId);
  if (!record) throw new Error('That collection is gone. Pick another one.');
  return record;
}

function findNode(recipe, nodeId) {
  const node = recipe.nodes.find(candidate => candidate.id === nodeId);
  if (!node) throw new Error('That part is gone. Pick another one.');
  return node;
}

function labelsTaken(recipe, exceptId = null) {
  return new Set((recipe.collections ?? []).filter(record => record.id !== exceptId).map(record => nameOfCollection(record).trim().toLowerCase()));
}

function newCollectionId(recipe, label) {
  const taken = new Set((recipe.collections ?? []).map(record => record.id));
  const stem = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'collection';
  let id = stem;
  for (let suffix = 2; taken.has(id); suffix += 1) id = `${stem}-${suffix}`;
  return id;
}

/** The first of "Collection", "Collection 2", ... that no other collection uses. */
export function nextCollectionLabel(recipe) {
  const taken = labelsTaken(recipe);
  let label = 'Collection';
  for (let number = 2; taken.has(label.toLowerCase()); number += 1) label = `Collection ${number}`;
  return label;
}

export function createCollectionEdit(recipe) {
  if ((recipe.collections ?? []).length >= MAXIMUM_COLLECTIONS) throw new Error(`The scene already has ${MAXIMUM_COLLECTIONS} collections, the most it can hold. Delete one first.`);
  const label = nextCollectionLabel(recipe);
  const id = newCollectionId(recipe, label);
  return { label: `Create collection ${label}`, id, operations: [setCollections([...(recipe.collections ?? []), { id, label, visible: true }])] };
}

export function renameCollectionEdit(recipe, collectionId, requestedLabel) {
  const label = requestedLabel.trim();
  const record = findCollection(recipe, collectionId);
  if (labelsTaken(recipe, collectionId).has(label.toLowerCase())) throw new Error(`A collection named ${label} already exists. Pick another name.`);
  const records = recipe.collections.map(candidate => (candidate.id === collectionId ? { ...candidate, label } : candidate));
  return { label: `Rename collection ${nameOfCollection(record)} to ${label}`, operations: [setCollections(records)] };
}

export function toggleCollectionEdit(recipe, collectionId) {
  const record = findCollection(recipe, collectionId);
  const showing = record.visible === false;
  const records = recipe.collections.map(candidate => {
    if (candidate.id !== collectionId) return candidate;
    const { visible, ...others } = candidate;
    return showing ? others : { ...others, visible: false };
  });
  return { label: `${showing ? 'Show' : 'Hide'} collection ${nameOfCollection(record)}`, operations: [setCollections(records)] };
}

/** A collection whose parent was deleted moves up to the deleted one's own parent, or to the top when that had none. */
function withParentReplaced(candidate, deletedId, grandparentId) {
  if (candidate.parent !== deletedId) return candidate;
  const { parent, ...others } = candidate;
  return grandparentId === undefined ? others : { ...others, parent: grandparentId };
}

/** Deletes a collection; with `release` its parts leave it first, in the same step. Without it a collection that still has parts is refused. */
export function deleteCollectionEdit(recipe, collectionId, { release = false } = {}) {
  const record = findCollection(recipe, collectionId);
  const members = recipe.nodes.filter(node => (node.collections ?? []).includes(collectionId));
  if (members.length > 0 && !release) throw new Error(`${nameOfCollection(record)} still holds ${members.length} parts. Delete it with its parts released, or move them out first.`);
  const operations = members.map(node => setMembership(node, node.collections.filter(id => id !== collectionId)));
  operations.push(setCollections(recipe.collections.filter(candidate => candidate.id !== collectionId).map(candidate => withParentReplaced(candidate, collectionId, record.parent))));
  const suffix = members.length > 0 ? ` and release ${partsText(members.length)}` : '';
  return { label: `Delete collection ${nameOfCollection(record)}${suffix}`, operations };
}

/** The parts an action reaches: every selected part when the acted-on part is among them, otherwise that part alone. */
export function targetNodeIdsOf(recipe, nodeId, selectedIds) {
  const selected = new Set(selectedIds);
  if (!selected.has(nodeId)) return [nodeId];
  return recipe.nodes.filter(node => selected.has(node.id)).map(node => node.id);
}

function membershipAfter(node, { fromId, toId, keep }) {
  const current = node.collections ?? [];
  const next = keep || fromId === null ? [...current] : current.filter(id => id !== fromId);
  if (toId !== null && !next.includes(toId)) next.push(toId);
  return next;
}

const sameList = (first, second) => first.length === second.length && first.every((id, index) => id === second[index]);

/**
 * Puts parts into `toId` (null to only leave `fromId`); each leaves `fromId` unless `keep` is true. One step for all of them:
 * a part that would pass four collections refuses the whole step. Returns null when nothing would change.
 */
export function moveNodesEdit(recipe, nodeIds, { fromId = null, toId = null, keep = false }) {
  for (const id of nodeIds) findNode(recipe, id);
  const wanted = new Set(nodeIds);
  const nodes = recipe.nodes.filter(node => wanted.has(node.id));
  const target = toId === null ? null : findCollection(recipe, toId);
  const source = fromId === null ? null : findCollection(recipe, fromId);
  const changes = [];
  for (const node of nodes) {
    const next = membershipAfter(node, { fromId, toId, keep });
    if (next.length > MAXIMUM_NODE_COLLECTIONS) {
      const tail = nodes.length > 1 ? ' No part was changed.' : '';
      throw new Error(`${nameOfNode(node)} already belongs to ${MAXIMUM_NODE_COLLECTIONS} collections, the most a part can join. Remove it from one first.${tail}`);
    }
    if (!sameList(next, node.collections ?? [])) changes.push({ node, next });
  }
  if (changes.length === 0) return null;
  const operations = changes.map(({ node, next }) => setMembership(node, next));
  const adding = keep && source !== null;
  const what = changes.length > 1 ? partsText(changes.length) : nameOfNode(changes[0].node);
  if (target === null) return { label: `Remove ${what} from ${nameOfCollection(source)}`, operations };
  const verb = adding ? 'Add' : 'Move';
  const joiner = changes.length > 1 || adding ? 'to' : 'into';
  return { label: `${verb} ${what} ${joiner} ${nameOfCollection(target)}`, operations };
}

export const moveNodeEdit = (recipe, nodeId, options) => moveNodesEdit(recipe, [nodeId], options);

// Fold state and the panel's own open state live for the session, per document (controller), and never reach the recipe.
// `looseFolded` is its own flag so a collection may carry any id, whatever the "No collection" group is called.
const sessionStates = new WeakMap();
function sessionStateOf(controller) {
  if (!sessionStates.has(controller)) sessionStates.set(controller, { open: false, folded: new Set(), looseFolded: false });
  return sessionStates.get(controller);
}

// A row's key only names it for the Map of row elements and models; it is never taken apart again.
const collectionRowKey = collectionId => JSON.stringify(['collection', collectionId]);
const partRowKey = (collectionId, nodeId) => JSON.stringify(['part', collectionId, nodeId]);
const LOOSE_ROW_KEY = JSON.stringify(['loose']);

function iconButton(documentReference, createElement, createIcon, iconName, label, properties = {}) {
  const button = createElement(documentReference, 'button', { type: 'button', ...properties }, createIcon(documentReference, iconName));
  button.dataset.icon = iconName;
  button.setAttribute('aria-label', label);
  return button;
}

/** Mounts the Collections panel in the Scene dock; `sync()` rebuilds the rows that changed. */
export function mountCollectionsPanel({ documentReference, createElement, createIcon, container, controller, loadAgentSceneModules, selectedNodeIds, announce, announceError }) {
  const session = sessionStateOf(controller);
  let lastKey = '';
  let menu = null;
  let drag = null;
  let editor = null;
  let pendingFocus = null;
  let rowElements = new Map();
  let rowModels = new Map();

  const button = (iconName, label, properties) => iconButton(documentReference, createElement, createIcon, iconName, label, properties);
  const tree = createElement(documentReference, 'div', { className: 'crucible-studio-collection-tree', attributes: { role: 'tree', 'aria-label': 'Collections' } });
  const emptyNote = createElement(documentReference, 'div', { className: 'crucible-studio-empty-note', textContent: 'No collections yet. Use New collection to group parts.' });
  const body = createElement(documentReference, 'div', { className: 'crucible-studio-collections-body', hidden: true }, tree, emptyNote);
  const titleSpan = createElement(documentReference, 'span', { textContent: 'Collections' });
  const chevron = createIcon(documentReference, 'chevron');
  chevron.classList?.add('crucible-studio-chevron');
  const toggleButton = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-collections-head', attributes: { 'aria-expanded': 'false' }, dataset: { collectionsToggle: 'true' } }, chevron, createIcon(documentReference, 'scene'), titleSpan);
  const createButton = button('add', 'New collection', { className: 'crucible-studio-collections-new', dataset: { collectionAdd: 'true' } });
  const header = createElement(documentReference, 'div', { className: 'crucible-studio-collections-header' }, toggleButton, createButton);
  const root = createElement(documentReference, 'section', { className: 'crucible-studio-collections', dataset: { open: 'false', collectionsPanel: 'true' }, attributes: { 'aria-label': 'Collections' } }, header, body);
  container?.append(root);

  function report(error) {
    announceError(error?.message || 'The collection edit failed.');
  }

  async function applyEdit(edit) {
    await loadAgentSceneModules?.(edit.operations);
    controller.changeAsStep(edit.label, () => controller.applyImportOperations(edit.operations, { detail: { kind: 'topology' } }));
    announce?.(edit.label, undefined, 'success', { quiet: true });
    sync();
  }

  async function run(makeEdit) {
    try {
      const edit = makeEdit(controller.exportRecipe());
      if (edit) await applyEdit(edit);
      return edit;
    } catch (error) {
      report(error);
      return null;
    }
  }

  function setOpen(nextOpen) {
    session.open = Boolean(nextOpen);
    root.dataset.open = session.open ? 'true' : 'false';
    toggleButton.setAttribute('aria-expanded', session.open ? 'true' : 'false');
    body.hidden = !session.open;
    if (session.open) body.removeAttribute('hidden');
    else body.setAttribute('hidden', '');
  }

  const isFolded = model => (model.kind === 'loose' ? session.looseFolded : session.folded.has(model.collectionId));

  function setFolded(model, folded) {
    if (model.kind === 'loose') session.looseFolded = folded;
    else if (folded) session.folded.add(model.collectionId);
    else session.folded.delete(model.collectionId);
    sync();
  }

  const focusTargetOf = rowKey => ({ rowKey, model: rowModels.get(rowKey) });

  function openMenu(rowKey) {
    menu = menu?.rowKey === rowKey ? null : { rowKey };
    pendingFocus = menu ? { menuItem: 0 } : focusTargetOf(rowKey);
    sync();
  }

  function closeMenu() {
    if (!menu) return;
    pendingFocus = focusTargetOf(menu.rowKey);
    menu = null;
    sync();
  }

  function startRename(collectionId) {
    const rowKey = collectionRowKey(collectionId);
    const row = rowElements.get(rowKey);
    const recipe = controller.exportRecipe();
    const record = (recipe.collections ?? []).find(candidate => candidate.id === collectionId);
    const anchor = row?.querySelector('.crucible-studio-tree-select');
    if (!record || !anchor || editor?.isOpen) return;
    const current = nameOfCollection(record);
    editor = openNameEditor({
      documentReference,
      createElement,
      createIcon,
      anchor,
      coverOnly: true,
      text: current,
      label: `Rename collection ${current}`,
      validate: text => {
        const checked = validateNodeLabel(text);
        if (!checked.ok) return checked;
        const taken = labelsTaken(controller.exportRecipe(), collectionId).has(checked.value.toLowerCase());
        return taken ? { ok: false, reason: `A collection named ${checked.value} already exists.` } : checked;
      },
      isStale: () => !(controller.exportRecipe().collections ?? []).some(candidate => candidate.id === collectionId),
      onCommit: async value => {
        if (value === current) return null;
        try {
          const edit = renameCollectionEdit(controller.exportRecipe(), collectionId, value);
          await applyEdit(edit);
          return null;
        } catch (error) {
          return { error: error.message };
        }
      },
      onClose: () => {
        editor = null;
        pendingFocus = focusTargetOf(rowKey);
        lastKey = '';
        sync();
      },
    });
  }

  function moveByDrop(event, toId) {
    if (!drag) return;
    event.preventDefault?.();
    const { nodeIds, fromId } = drag;
    drag = null;
    void run(recipe => moveNodesEdit(recipe, nodeIds, { fromId, toId, keep: Boolean(event.altKey) && toId !== null }));
  }

  function bindDropTarget(row, toId) {
    row.addEventListener('dragover', event => {
      if (!drag) return;
      event.preventDefault?.();
      row.dataset.dropTarget = 'true';
    });
    row.addEventListener('dragleave', () => {
      delete row.dataset.dropTarget;
    });
    row.addEventListener('drop', event => {
      delete row.dataset.dropTarget;
      moveByDrop(event, toId);
    });
  }

  function treeRow(rowKey, model, properties, ...children) {
    rowModels.set(rowKey, model);
    const level = model.kind === 'part' ? 2 : 1;
    const row = createElement(documentReference, 'div', {
      className: 'crucible-studio-tree-row crucible-studio-collection-row',
      dataset: { rowKey, selected: 'false', level: String(level), ...properties.dataset },
      attributes: { role: 'treeitem', 'aria-level': String(level), 'aria-selected': properties.selected ? 'true' : 'false', ...properties.attributes },
    }, ...children);
    if (properties.selected) row.dataset.selected = 'true';
    return row;
  }

  function selectButton(iconName, text, hidden, extra = {}) {
    const icon = createIcon(documentReference, iconName);
    icon.classList?.add('crucible-studio-tree-badge');
    return createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-tree-select',
      dataset: { hidden: hidden ? 'true' : 'false', primary: 'true', ...extra },
    }, icon, createElement(documentReference, 'span', { className: 'crucible-studio-tree-label', textContent: text }));
  }

  function moreButton(rowKey, label) {
    const more = button('more', label, { className: 'crucible-studio-collection-more', attributes: { 'aria-haspopup': 'menu', 'aria-expanded': menu?.rowKey === rowKey ? 'true' : 'false' }, dataset: { rowMenu: rowKey } });
    more.addEventListener('click', () => openMenu(rowKey));
    return more;
  }

  function foldButton(model, label, folded) {
    const disclosure = button('chevron', `${folded ? 'Expand' : 'Collapse'} ${label}`, {
      className: 'crucible-studio-collection-fold',
      attributes: { 'aria-expanded': folded ? 'false' : 'true' },
      dataset: { folded: folded ? 'true' : 'false', ...(model.kind === 'loose' ? { looseFold: 'true' } : { collectionFold: model.collectionId }) },
    });
    disclosure.addEventListener('click', () => setFolded(model, !folded));
    return disclosure;
  }

  function countCell(count, extra) {
    return createElement(documentReference, 'span', { className: 'crucible-studio-collection-count', textContent: String(count), attributes: { title: partsText(count) }, dataset: extra });
  }

  function buildCollectionRow(collection, folded) {
    const rowKey = collectionRowKey(collection.id);
    const model = { kind: 'collection', collectionId: collection.id, nodeId: null };
    const name = selectButton('scene', collection.label, !collection.visible, { collectionName: collection.id });
    name.addEventListener('click', () => {
      if (collection.members.length > 0) controller.selectNodes(collection.members.map(node => node.id));
    });
    name.addEventListener('dblclick', () => startRename(collection.id));
    const eye = button(collection.visible ? 'eye' : 'eyeOff', `${collection.visible ? 'Hide' : 'Show'} collection ${collection.label}`, {
      className: 'crucible-studio-tree-eye',
      dataset: { collectionVisibility: collection.id, hidden: collection.visible ? 'false' : 'true' },
    });
    eye.addEventListener('click', () => void run(recipe => toggleCollectionEdit(recipe, collection.id)));
    const row = treeRow(rowKey, model, { attributes: { 'aria-expanded': folded ? 'false' : 'true' }, dataset: { collectionId: collection.id } }, foldButton(model, collection.label, folded), name, countCell(collection.members.length, { collectionCount: collection.id }), eye, moreButton(rowKey, `Actions for collection ${collection.label}`));
    bindDropTarget(row, collection.id);
    return row;
  }

  function buildLooseRow(count, folded) {
    const model = { kind: 'loose', collectionId: null, nodeId: null };
    const name = selectButton('scene', 'No collection', false, { looseName: 'true' });
    const row = treeRow(LOOSE_ROW_KEY, model, { attributes: { 'aria-expanded': folded ? 'false' : 'true' }, dataset: { looseGroup: 'true' } }, foldButton(model, 'parts in no collection', folded), name, countCell(count, { looseCount: 'true' }));
    bindDropTarget(row, null);
    return row;
  }

  function dragTargetsOf(nodeId) {
    return targetNodeIdsOf(controller.exportRecipe(), nodeId, selectedNodeIds());
  }

  function buildPartRow(node, collectionId, selected, hiddenByCollection, lockContext) {
    const rowKey = partRowKey(collectionId, node.id);
    const model = { kind: 'part', collectionId, nodeId: node.id };
    const name = selectButton('node', nameOfNode(node), node.visible === false || hiddenByCollection, { collectionPart: node.id });
    name.addEventListener('click', event => {
      const toggles = event.shiftKey || event.ctrlKey || event.metaKey;
      if (toggles) controller.selectNodes([node.id], { mode: 'toggle' });
      else controller.selectNode(node.id);
    });
    const buttons = createNodeRowButtons({ documentReference, createIconButton: (documentRef, iconName, label, properties) => iconButton(documentRef, createElement, createIcon, iconName, label, properties), controller, node, ...lockContext });
    const row = treeRow(rowKey, model, { selected, dataset: { nodeId: node.id } }, name, ...buttons, moreButton(rowKey, `Move ${nameOfNode(node)} to a collection`));
    row.draggable = true;
    row.addEventListener('dragstart', event => {
      drag = { nodeIds: dragTargetsOf(node.id), fromId: collectionId };
      event.dataTransfer?.setData?.('text/plain', node.id);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copyMove';
      row.dataset.dragging = 'true';
    });
    row.addEventListener('dragend', () => {
      drag = null;
      delete row.dataset.dragging;
    });
    return row;
  }

  function closeMenuThen(rowKey, action) {
    menu = null;
    pendingFocus = focusTargetOf(rowKey);
    sync();
    action();
  }

  function collectionMenuItems(model, recipe) {
    const collectionId = model.collectionId;
    const collection = findCollection(recipe, collectionId);
    const members = recipe.nodes.filter(node => (node.collections ?? []).includes(collectionId)).length;
    const items = [[`Rename ${nameOfCollection(collection)}`, () => startRename(collectionId)]];
    if (members === 0) items.push([`Delete ${nameOfCollection(collection)}`, () => run(current => deleteCollectionEdit(current, collectionId))]);
    else items.push([`Delete ${nameOfCollection(collection)} and release ${partsText(members)}`, () => run(current => deleteCollectionEdit(current, collectionId, { release: true }))]);
    return items;
  }

  function partMenuItems(model, recipe) {
    const { collectionId: fromId, nodeId } = model;
    const targetIds = () => targetNodeIdsOf(controller.exportRecipe(), nodeId, selectedNodeIds());
    const count = targetNodeIdsOf(recipe, nodeId, selectedNodeIds()).length;
    const what = count > 1 ? `${partsText(count)} ` : '';
    const inside = findNode(recipe, nodeId).collections ?? [];
    const items = [];
    for (const record of recipe.collections ?? []) {
      if (record.id === fromId) continue;
      const name = nameOfCollection(record);
      items.push([count > 1 ? `Move ${what}to ${name}` : `Move to ${name}`, () => run(current => moveNodesEdit(current, targetIds(), { fromId, toId: record.id }))]);
      if (fromId !== null && !inside.includes(record.id)) items.push([count > 1 ? `Also add ${what}to ${name}` : `Also add to ${name}`, () => run(current => moveNodesEdit(current, targetIds(), { fromId, toId: record.id, keep: true }))]);
    }
    if (fromId !== null) items.push([count > 1 ? `Remove ${what}from ${nameOfCollection(findCollection(recipe, fromId))}` : `Remove from ${nameOfCollection(findCollection(recipe, fromId))}`, () => run(current => moveNodesEdit(current, targetIds(), { fromId, toId: null }))]);
    return items;
  }

  function buildMenu(rowKey, recipe) {
    const model = rowModels.get(rowKey);
    const items = model.kind === 'collection' ? collectionMenuItems(model, recipe) : partMenuItems(model, recipe);
    const element = createElement(documentReference, 'div', { className: 'crucible-studio-collection-menu', attributes: { role: 'menu', 'aria-label': 'Collection actions' }, dataset: { collectionMenu: rowKey, level: model.kind === 'part' ? '2' : '1' } });
    if (items.length === 0) element.append(createElement(documentReference, 'div', { className: 'crucible-studio-empty-note', textContent: 'Create a collection first.' }));
    for (const [text, action] of items) {
      const item = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-collection-menu-item', textContent: text, attributes: { role: 'menuitem' } });
      item.addEventListener('click', () => closeMenuThen(rowKey, action));
      item.addEventListener('pointerenter', () => item.focus({ preventScroll: true }));
      element.append(item);
    }
    return element;
  }

  function primaryOf(row) {
    return row ? Array.from(row.children).find(child => child.dataset.primary === 'true') : undefined;
  }

  function rowOf(element) {
    for (let node = element; node; node = node.parentNode) {
      if (node.dataset?.rowKey !== undefined) return node;
    }
    return null;
  }

  function focusPrimary(rowKey, offset = 0) {
    const keys = [...rowElements.keys()];
    const target = rowElements.get(keys[keys.indexOf(rowKey) + offset]);
    primaryOf(target)?.focus({ preventScroll: true });
  }

  tree.addEventListener('focusin', event => {
    const row = rowOf(event.target);
    for (const candidate of rowElements.values()) {
      const primary = primaryOf(candidate);
      if (primary) primary.tabIndex = candidate === row ? 0 : -1;
    }
  });

  const parentRowKeyOf = model => (model.collectionId === null ? LOOSE_ROW_KEY : collectionRowKey(model.collectionId));

  tree.addEventListener('keydown', event => {
    const menuEntry = event.target.parentNode?.dataset?.collectionMenu !== undefined ? event.target : null;
    if (menuEntry) {
      const entries = Array.from(menuEntry.parentNode.children);
      const index = entries.indexOf(menuEntry);
      if (event.key === 'ArrowDown') entries[(index + 1) % entries.length].focus();
      else if (event.key === 'ArrowUp') entries[(index - 1 + entries.length) % entries.length].focus();
      else if (event.key === 'Escape') closeMenu();
      else return;
      event.preventDefault();
      return;
    }
    const row = rowOf(event.target);
    if (!row || editor?.isOpen) return;
    const rowKey = row.dataset.rowKey;
    const model = rowModels.get(rowKey);
    if (!model) return;
    const foldable = model.kind !== 'part';
    const folded = foldable && isFolded(model);
    if (event.key === 'ArrowDown') focusPrimary(rowKey, 1);
    else if (event.key === 'ArrowUp') focusPrimary(rowKey, -1);
    else if (event.key === 'ArrowRight' && foldable && folded) setFolded(model, false);
    else if (event.key === 'ArrowLeft' && foldable && !folded) setFolded(model, true);
    else if (event.key === 'ArrowLeft' && model.kind === 'part') focusPrimary(parentRowKeyOf(model));
    else if (event.key === 'F2' && model.kind === 'collection') startRename(model.collectionId);
    else if ((event.key === 'm' || event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && model.kind !== 'loose') openMenu(rowKey);
    else return;
    event.preventDefault();
  });

  toggleButton.addEventListener('click', () => {
    setOpen(!session.open);
    sync();
  });

  createButton.addEventListener('click', async () => {
    setOpen(true);
    const edit = await run(recipe => createCollectionEdit(recipe));
    if (edit) startRename(edit.id);
  });

  // The same row when it is still there; else the same part under another collection, else its collection, else the first row.
  function rowKeyToFocus(wanted) {
    if (rowElements.has(wanted.rowKey)) return wanted.rowKey;
    const { model } = wanted;
    const samePart = model?.nodeId ? [...rowModels].find(([, candidate]) => candidate.kind === 'part' && candidate.nodeId === model.nodeId) : undefined;
    if (samePart) return samePart[0];
    const parentKey = model && model.kind !== 'loose' ? parentRowKeyOf(model) : undefined;
    if (parentKey !== undefined && rowElements.has(parentKey)) return parentKey;
    return [...rowElements.keys()][0];
  }

  function restoreFocus(wanted) {
    if (!wanted) return;
    if (wanted.menuItem !== undefined) {
      tree.querySelector('.crucible-studio-collection-menu')?.children[wanted.menuItem]?.focus({ preventScroll: true });
      return;
    }
    const rowKey = rowKeyToFocus(wanted);
    const row = rowElements.get(rowKey);
    const target = wanted.buttonIndex === undefined || rowKey !== wanted.rowKey ? primaryOf(row) : row?.children[wanted.buttonIndex];
    target?.focus({ preventScroll: true });
  }

  function focusedPosition() {
    const row = rowOf(documentReference.activeElement);
    if (!row || !tree.contains?.(row)) return null;
    return { ...focusTargetOf(row.dataset.rowKey), buttonIndex: Array.from(row.children).indexOf(documentReference.activeElement) };
  }

  function forgetDeletedFolds(collections) {
    const present = new Set(collections.map(collection => collection.id));
    for (const id of [...session.folded]) if (!present.has(id)) session.folded.delete(id);
  }

  const memberKey = (node, lockContext) => [node.id, `${nameOfNode(node)}:${node.visible ?? true}`, lockContext.owners.get(node.id) ?? '', node.properties?.locked === true];

  function sync() {
    const recipe = controller.exportRecipe();
    const { collections, loose } = collectionTreeOf(recipe);
    forgetDeletedFolds(collections);
    titleSpan.textContent = collections.length > 0 ? `Collections (${collections.length})` : 'Collections';
    emptyNote.hidden = collections.length > 0;
    tree.hidden = collections.length === 0;
    if (editor?.isOpen) return;
    const selected = new Set(selectedNodeIds());
    const lockContext = { nodeById: new Map(recipe.nodes.map(node => [node.id, node])), owners: lockOwnersOf(recipe.nodes) };
    const key = JSON.stringify([session.open, [...session.folded], session.looseFolded, menu, collections.map(collection => [collection.id, collection.label, collection.visible, collection.members.map(node => memberKey(node, lockContext))]), loose.map(node => memberKey(node, lockContext)), [...selected]]);
    if (key === lastKey) return;
    lastKey = key;
    setOpen(session.open);
    if (!session.open) return;
    const focused = pendingFocus ?? focusedPosition();
    pendingFocus = null;
    const rows = [];
    const rowMap = new Map();
    rowModels = new Map();
    const add = (rowKey, element) => {
      rows.push(element);
      rowMap.set(rowKey, element);
      if (menu?.rowKey === rowKey) rows.push(buildMenu(rowKey, recipe));
    };
    for (const collection of collections) {
      const folded = session.folded.has(collection.id);
      add(collectionRowKey(collection.id), buildCollectionRow(collection, folded));
      if (folded) continue;
      for (const node of collection.members) add(partRowKey(collection.id, node.id), buildPartRow(node, collection.id, selected.has(node.id), !collection.visible, lockContext));
    }
    if (collections.length > 0) {
      add(LOOSE_ROW_KEY, buildLooseRow(loose.length, session.looseFolded));
      if (!session.looseFolded) for (const node of loose) add(partRowKey(null, node.id), buildPartRow(node, null, selected.has(node.id), false, lockContext));
    }
    rowElements = rowMap;
    tree.replaceChildren(...rows);
    const first = primaryOf(rowMap.values().next().value);
    if (first) first.tabIndex = 0;
    for (const element of rowMap.values()) {
      const primary = primaryOf(element);
      if (primary && primary !== first) primary.tabIndex = -1;
    }
    restoreFocus(focused);
  }

  return Object.freeze({ element: root, sync, setOpen: nextOpen => { setOpen(nextOpen); sync(); } });
}

// Rows are grids with six fixed columns (fold, name, count, eye, lock, menu), so every count, eye and menu button of every
// row stands in the same column. A part row has no fold, so its name starts in the name column, one icon and gap in, where a
// collection's label starts. The open menu is its own untinted group below the row, its items starting at the label too.
registerStudioStyle(`
.crucible-studio-collections {
  display: grid;
  gap: var(--studio-space-8);
  margin-block-start: var(--studio-space-16);
}
.crucible-studio-collections [hidden] { display: none; }
/* In the Scene card, which keeps a share of the column, the panel scrolls on its own under a header that stays in view, and
   the Scene list above keeps room for two rows, so a short window never clips the header or squeezes the list away. */
.crucible-studio-outliner > .crucible-studio-collections {
  flex: 0 0 auto;
  min-block-size: 0;
  /* Never more than 65% of the card, and always leaving the card head and two Scene rows. */
  max-block-size: min(65%, calc(100% - 140px));
  overflow-y: scroll;
  overscroll-behavior: contain;
  padding-inline: var(--studio-space-8);
  padding-block-end: var(--studio-space-8);
}
/* The scrollbar is always drawn, so a cut-off row list says there is more below. */
.crucible-studio-outliner > .crucible-studio-collections::-webkit-scrollbar { inline-size: var(--studio-scrollbar-size); }
.crucible-studio-outliner > .crucible-studio-collections::-webkit-scrollbar-thumb {
  border-radius: 4px;
  background: color-mix(in srgb, var(--studio-text) 40%, transparent);
}
.crucible-studio-outliner > .crucible-studio-collections::-webkit-scrollbar-track { background: color-mix(in srgb, var(--studio-text) 8%, transparent); border-radius: 4px; }
.crucible-studio-outliner:has(> .crucible-studio-collections[data-open="true"]) > .crucible-studio-tree { min-block-size: 80px; }
.crucible-studio-outliner > .crucible-studio-collections > .crucible-studio-collections-header {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
  background: var(--studio-panel);
}
.crucible-studio-collections-header {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio button.crucible-studio-collections-head {
  display: grid;
  grid-template-columns: 14px 14px minmax(0, 1fr);
  align-items: center;
  justify-items: start;
  gap: var(--studio-space-4);
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 28px;
  padding: 0 var(--studio-space-8);
  border: 0;
  background: transparent;
  color: var(--studio-text);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
  text-align: start;
  cursor: pointer;
}
.crucible-studio button.crucible-studio-collections-head:focus-visible { outline: 2px solid var(--studio-accent); outline-offset: -2px; border-radius: 8px; }
.crucible-studio-collections[data-open="true"] .crucible-studio-collections-head .crucible-studio-chevron { transform: rotate(90deg); }
.crucible-studio-collections {
  --studio-collection-column: 26px;
  --studio-collection-fold-column: 24px;
}
.crucible-studio-collections-body { display: grid; gap: var(--studio-space-4); }
.crucible-studio-collection-tree {
  display: grid;
  gap: var(--studio-space-4);
  /* The Scene list's row and icon sizes. */
  --studio-collection-icon: 15px;
  --studio-collection-label-offset: calc(var(--studio-space-4) + var(--studio-collection-icon) + var(--studio-space-4));
  /* Where a collection's label starts in its row: the row inset, the fold column, the name button's border and its icon with its gap. */
  --studio-collection-label-start: calc(var(--studio-space-8) + var(--studio-collection-fold-column) + 1px + var(--studio-collection-label-offset));
}
.crucible-studio-collection-tree .crucible-studio-collection-row {
  display: grid;
  grid-template-columns: var(--studio-collection-fold-column) minmax(0, 1fr) var(--studio-collection-fold-column) repeat(3, var(--studio-collection-column));
  align-items: center;
  gap: 0;
  padding: 0 2px 0 var(--studio-space-8);
}
.crucible-studio-collection-tree .crucible-studio-collection-row > * { grid-row: 1; }
.crucible-studio-collection-row[data-level="1"]:not(:first-child) { margin-block-start: var(--studio-space-4); }
.crucible-studio-collection-row .crucible-studio-collection-fold { grid-column: 1; }
.crucible-studio-collection-row .crucible-studio-tree-select { grid-column: 2; }
.crucible-studio-collection-row .crucible-studio-collection-count { grid-column: 3; }
.crucible-studio-collection-row .crucible-studio-tree-eye { grid-column: 4; }
.crucible-studio-collection-row .crucible-studio-tree-lock { grid-column: 5; }
.crucible-studio-collection-row .crucible-studio-collection-more { grid-column: 6; }
.crucible-studio-collection-row[data-level="2"] > .crucible-studio-tree-select {
  grid-column: 2 / 4;
  padding-inline-start: var(--studio-collection-label-offset);
}
.crucible-studio-collection-row .crucible-studio-tree-select .crucible-studio-icon {
  inline-size: var(--studio-collection-icon);
  block-size: var(--studio-collection-icon);
}
.crucible-studio-collection-row[data-drop-target="true"] {
  background: color-mix(in srgb, var(--studio-accent) 22%, transparent);
  outline: 1px solid var(--studio-accent);
  outline-offset: -1px;
}
.crucible-studio-collection-row[data-dragging="true"] { opacity: 0.55; }
.crucible-studio-collection-tree .crucible-studio-collection-row button:hover,
.crucible-studio-collection-tree .crucible-studio-collection-row button:active { background: transparent; }
.crucible-studio-collection-row .crucible-studio-tree-select[data-hidden="true"] { color: var(--studio-muted); }
/* The field sits in the name's own cell, from the label to the cell's end, so it follows whatever width the buttons after it leave. */
.crucible-studio-collection-tree .crucible-studio-collection-row .crucible-studio-name-editor {
  --studio-name-row-inset: 2px;
  position: relative;
  grid-column: 2;
  z-index: 1;
  align-self: stretch;
  justify-self: stretch;
  inset: auto;
  margin-inline-start: calc(var(--studio-collection-label-offset) - var(--studio-name-row-inset));
  padding: 0 var(--studio-name-row-inset);
  font-family: var(--studio-font);
  font-size: 12.5px;
}
.crucible-studio-collection-row .crucible-studio-name-field { flex: 1 1 auto; align-self: stretch; }
.crucible-studio button.crucible-studio-collection-fold {
  min-inline-size: var(--studio-collection-fold-column);
  inline-size: var(--studio-collection-fold-column);
  min-block-size: 28px;
  padding-inline: 0;
}
.crucible-studio button.crucible-studio-collection-more,
.crucible-studio button.crucible-studio-collections-new,
.crucible-studio-collection-row button.crucible-studio-tree-eye,
.crucible-studio-collection-row button.crucible-studio-tree-lock {
  min-inline-size: var(--studio-collection-column);
  inline-size: var(--studio-collection-column);
  min-block-size: 28px;
}
.crucible-studio button.crucible-studio-collection-fold .crucible-studio-icon { transition: transform 120ms; }
.crucible-studio button.crucible-studio-collection-fold[data-folded="false"] .crucible-studio-icon { transform: rotate(90deg); }
.crucible-studio button.crucible-studio-collection-fold:focus-visible,
.crucible-studio button.crucible-studio-collection-more:focus-visible,
.crucible-studio button.crucible-studio-collections-head:focus-visible,
.crucible-studio button.crucible-studio-collections-new:focus-visible { outline-offset: -2px; }
.crucible-studio-collection-count { color: var(--studio-muted); font-size: 12px; text-align: end; padding-inline: 0 var(--studio-space-4); }
.crucible-studio-collection-row button.crucible-studio-collection-more[data-icon] { color: var(--studio-text); }
.crucible-studio-collection-row button.crucible-studio-tree-eye[data-icon],
.crucible-studio-collection-row button.crucible-studio-tree-lock[data-icon] { color: var(--studio-icon); }
.crucible-studio-collection-row button.crucible-studio-collection-more[data-icon]:hover,
.crucible-studio-collection-row button.crucible-studio-tree-eye[data-icon]:hover,
.crucible-studio-collection-row button.crucible-studio-tree-lock[data-icon]:hover { color: var(--studio-text); }
.crucible-studio-collection-row button.crucible-studio-tree-lock[data-lock="own"] { color: var(--studio-text); }
.crucible-studio-collection-row button.crucible-studio-tree-lock[data-lock="inherited"] { color: var(--studio-muted); cursor: default; }
.crucible-studio-collection-row button.crucible-studio-tree-eye[data-hidden="true"] { opacity: 1; }
.crucible-studio button.crucible-studio-collection-more { opacity: 1; }
.crucible-studio-collection-row button.crucible-studio-collection-more .crucible-studio-icon { color: var(--studio-text); stroke-width: 2.6; }
.crucible-studio-collection-row:hover .crucible-studio-tree-lock:not([data-lock="inherited"]),
.crucible-studio-collection-row:focus-within .crucible-studio-tree-lock:not([data-lock="inherited"]),
.crucible-studio-collection-row[data-selected="true"] .crucible-studio-tree-lock:not([data-lock="inherited"]) { opacity: 1; }
@media (hover: none) {
  .crucible-studio button.crucible-studio-collection-more,
  .crucible-studio-collection-row button.crucible-studio-tree-eye { opacity: 1; }
}
.crucible-studio-collection-menu {
  display: grid;
  gap: 2px;
  margin: 0;
  padding: 0;
}
/* Hover moves focus to the item, so one item is highlighted at a time whichever input chose it. */
.crucible-studio button.crucible-studio-collection-menu-item {
  justify-content: flex-start;
  min-block-size: 28px;
  padding: 0 var(--studio-space-8) 0 var(--studio-collection-label-start);
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--studio-text);
  font-size: 12px;
  text-align: start;
}
/* A part's menu lines up with the part's name, one icon and gap past a collection's. */
.crucible-studio-collection-menu[data-level="2"] button.crucible-studio-collection-menu-item {
  padding-inline-start: calc(var(--studio-collection-label-start) + var(--studio-collection-icon) + var(--studio-space-4));
}
.crucible-studio button.crucible-studio-collection-menu-item:focus {
  outline: none;
  background: color-mix(in srgb, var(--studio-text) 8%, transparent);
}
`);
