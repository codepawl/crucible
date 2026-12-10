import { createNodeRowButtons, lockOwnersOf } from './studio-lock-toggle.js';
import { openNameEditor, validateNodeLabel } from './studio-name-editor.js';
import { registerStudioStyle } from './studio-registry.js';

// The Collections panel (#3895): the recipe's collections as a tree with their member parts, in the Scene dock.
// A collection is { id, label?, visible? } and a part joins up to four of them through its own `collections` list, so the
// tree has one level of collections and a part that joins several shows under each. Collections carry no parent and no lock.
// Every edit is an ordinary scene operation with no agent actor, so one history step each and no lock ever blocks the person.

const MAXIMUM_COLLECTIONS = 32;
const MAXIMUM_NODE_COLLECTIONS = 4;
const LOOSE_KEY = 'loose';

const nameOfNode = node => node.label ?? node.id;
const nameOfCollection = collection => collection.label ?? collection.id;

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

/** Deletes a collection; with `release` its parts leave it first, in the same step. Without it a collection that still has parts is refused. */
export function deleteCollectionEdit(recipe, collectionId, { release = false } = {}) {
  const record = findCollection(recipe, collectionId);
  const members = recipe.nodes.filter(node => (node.collections ?? []).includes(collectionId));
  if (members.length > 0 && !release) throw new Error(`${nameOfCollection(record)} still holds ${members.length} parts. Delete it with its parts released, or move them out first.`);
  const operations = members.map(node => setMembership(node, node.collections.filter(id => id !== collectionId)));
  operations.push(setCollections(recipe.collections.filter(candidate => candidate.id !== collectionId)));
  const suffix = members.length > 0 ? ` and release ${members.length} ${members.length === 1 ? 'part' : 'parts'}` : '';
  return { label: `Delete collection ${nameOfCollection(record)}${suffix}`, operations };
}

/** Puts a part into `toId` (null to only leave `fromId`); it leaves `fromId` unless `keep` is true. Returns null when nothing would change. */
export function moveNodeEdit(recipe, nodeId, { fromId = null, toId = null, keep = false }) {
  const node = findNode(recipe, nodeId);
  const current = node.collections ?? [];
  const target = toId === null ? null : findCollection(recipe, toId);
  let next = keep || fromId === null ? [...current] : current.filter(id => id !== fromId);
  if (toId !== null && !next.includes(toId)) next.push(toId);
  if (next.length > MAXIMUM_NODE_COLLECTIONS) throw new Error(`${nameOfNode(node)} already belongs to ${MAXIMUM_NODE_COLLECTIONS} collections, the most a part can join. Remove it from one first.`);
  if (next.length === current.length && next.every((id, index) => id === current[index])) return null;
  const source = fromId === null ? null : findCollection(recipe, fromId);
  let label;
  if (target === null) label = `Remove ${nameOfNode(node)} from ${nameOfCollection(source)}`;
  else label = `${keep && source ? 'Add' : 'Move'} ${nameOfNode(node)} ${keep && source ? 'to' : 'into'} ${nameOfCollection(target)}`;
  return { label, operations: [setMembership(node, next)] };
}

// Fold state and the panel's own open state live for the session, per document (controller), and never reach the recipe.
const sessionStates = new WeakMap();
function sessionStateOf(controller) {
  if (!sessionStates.has(controller)) sessionStates.set(controller, { open: false, folded: new Set() });
  return sessionStates.get(controller);
}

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

  function setFolded(foldKey, folded) {
    if (folded) session.folded.add(foldKey);
    else session.folded.delete(foldKey);
    sync();
  }

  function openMenu(rowKey) {
    menu = menu?.rowKey === rowKey ? null : { rowKey };
    pendingFocus = menu ? { menuItem: 0 } : { rowKey };
    sync();
  }

  function closeMenu() {
    if (!menu) return;
    pendingFocus = { rowKey: menu.rowKey };
    menu = null;
    sync();
  }

  function startRename(collectionId) {
    const row = rowElements.get(`c:${collectionId}`);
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
        pendingFocus = { rowKey: `c:${collectionId}` };
        lastKey = '';
        sync();
      },
    });
  }

  function moveByDrop(event, toId) {
    if (!drag) return;
    event.preventDefault?.();
    const { nodeId, fromId } = drag;
    drag = null;
    void run(recipe => moveNodeEdit(recipe, nodeId, { fromId, toId, keep: Boolean(event.altKey) && toId !== null }));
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

  function treeRow(rowKey, level, properties, ...children) {
    const row = createElement(documentReference, 'div', {
      className: 'crucible-studio-tree-row crucible-studio-collection-row',
      dataset: { rowKey, selected: 'false', level: String(level), ...properties.dataset },
      attributes: { role: 'treeitem', 'aria-level': String(level), 'aria-selected': properties.selected ? 'true' : 'false', ...properties.attributes },
    }, ...children);
    if (properties.selected) row.dataset.selected = 'true';
    return row;
  }

  function selectButton(iconName, text, hidden, extra = {}) {
    return createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-tree-select',
      dataset: { hidden: hidden ? 'true' : 'false', primary: 'true', ...extra },
    }, createIcon(documentReference, iconName), createElement(documentReference, 'span', { className: 'crucible-studio-tree-label', textContent: text }));
  }

  function moreButton(rowKey, label) {
    const more = button('more', label, { className: 'crucible-studio-collection-more', attributes: { 'aria-haspopup': 'menu', 'aria-expanded': menu?.rowKey === rowKey ? 'true' : 'false' }, dataset: { rowMenu: rowKey } });
    more.addEventListener('click', () => openMenu(rowKey));
    return more;
  }

  function buildCollectionRow(collection, folded) {
    const rowKey = `c:${collection.id}`;
    const disclosure = button('chevron', `${folded ? 'Expand' : 'Collapse'} ${collection.label}`, {
      className: 'crucible-studio-collection-fold',
      attributes: { 'aria-expanded': folded ? 'false' : 'true' },
      dataset: { collectionFold: collection.id, folded: folded ? 'true' : 'false' },
    });
    disclosure.addEventListener('click', () => setFolded(collection.id, !folded));
    const name = selectButton('scene', collection.label, !collection.visible, { collectionName: collection.id });
    name.addEventListener('click', () => {
      if (collection.members.length > 0) controller.selectNodes(collection.members.map(node => node.id));
    });
    name.addEventListener('dblclick', () => startRename(collection.id));
    const count = createElement(documentReference, 'span', { className: 'crucible-studio-collection-count', textContent: String(collection.members.length), attributes: { title: `${collection.members.length} ${collection.members.length === 1 ? 'part' : 'parts'}` }, dataset: { collectionCount: collection.id } });
    const eye = button(collection.visible ? 'eye' : 'eyeOff', `${collection.visible ? 'Hide' : 'Show'} collection ${collection.label}`, {
      className: 'crucible-studio-tree-eye',
      attributes: { 'aria-pressed': collection.visible ? 'true' : 'false' },
      dataset: { collectionVisibility: collection.id, hidden: collection.visible ? 'false' : 'true' },
    });
    eye.addEventListener('click', () => void run(recipe => toggleCollectionEdit(recipe, collection.id)));
    const row = treeRow(rowKey, 1, { attributes: { 'aria-expanded': folded ? 'false' : 'true' }, dataset: { collectionId: collection.id } }, disclosure, name, count, eye, moreButton(rowKey, `Actions for collection ${collection.label}`));
    bindDropTarget(row, collection.id);
    return row;
  }

  function buildLooseRow(count, folded) {
    const disclosure = button('chevron', `${folded ? 'Expand' : 'Collapse'} parts in no collection`, {
      className: 'crucible-studio-collection-fold',
      attributes: { 'aria-expanded': folded ? 'false' : 'true' },
      dataset: { collectionFold: LOOSE_KEY, folded: folded ? 'true' : 'false' },
    });
    disclosure.addEventListener('click', () => setFolded(LOOSE_KEY, !folded));
    const name = selectButton('node', 'No collection', false, { collectionName: LOOSE_KEY });
    const countText = createElement(documentReference, 'span', { className: 'crucible-studio-collection-count', textContent: String(count), dataset: { collectionCount: LOOSE_KEY } });
    const row = treeRow(LOOSE_KEY, 1, { attributes: { 'aria-expanded': folded ? 'false' : 'true' }, dataset: { collectionId: LOOSE_KEY } }, disclosure, name, countText);
    bindDropTarget(row, null);
    return row;
  }

  function buildPartRow(node, collectionId, selected, hiddenByCollection, lockContext) {
    const rowKey = `p:${collectionId ?? LOOSE_KEY}:${node.id}`;
    const name = selectButton('node', nameOfNode(node), node.visible === false || hiddenByCollection, { collectionPart: node.id });
    name.addEventListener('click', event => {
      const toggles = event.shiftKey || event.ctrlKey || event.metaKey;
      if (toggles) controller.selectNodes([node.id], { mode: 'toggle' });
      else controller.selectNode(node.id);
    });
    const row = treeRow(rowKey, 2, { selected, dataset: { nodeId: node.id } }, name, ...createNodeRowButtons({ documentReference, createIconButton: (documentRef, iconName, label, properties) => iconButton(documentRef, createElement, createIcon, iconName, label, properties), controller, node, ...lockContext }), moreButton(rowKey, `Move ${nameOfNode(node)} to a collection`));
    row.draggable = true;
    row.addEventListener('dragstart', event => {
      drag = { nodeId: node.id, fromId: collectionId };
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

  function buildMenu(rowKey, recipe) {
    const items = [];
    const [kind, first, second] = rowKey.split(':');
    if (kind === 'c') {
      const collection = findCollection(recipe, first);
      const members = recipe.nodes.filter(node => (node.collections ?? []).includes(first)).length;
      items.push([`Rename ${nameOfCollection(collection)}`, () => startRename(first)]);
      if (members === 0) items.push([`Delete ${nameOfCollection(collection)}`, () => run(current => deleteCollectionEdit(current, first))]);
      else items.push([`Delete ${nameOfCollection(collection)} and release ${members} ${members === 1 ? 'part' : 'parts'}`, () => run(current => deleteCollectionEdit(current, first, { release: true }))]);
    } else {
      const fromId = first === LOOSE_KEY ? null : first;
      const node = findNode(recipe, second);
      const inside = node.collections ?? [];
      for (const record of recipe.collections ?? []) {
        if (record.id === fromId) continue;
        items.push([`Move to ${nameOfCollection(record)}`, () => run(current => moveNodeEdit(current, node.id, { fromId, toId: record.id }))]);
        if (fromId !== null && !inside.includes(record.id)) items.push([`Also add to ${nameOfCollection(record)}`, () => run(current => moveNodeEdit(current, node.id, { fromId, toId: record.id, keep: true }))]);
      }
      if (fromId !== null) items.push([`Remove from ${nameOfCollection(findCollection(recipe, fromId))}`, () => run(current => moveNodeEdit(current, node.id, { fromId, toId: null }))]);
    }
    const element = createElement(documentReference, 'div', { className: 'crucible-studio-collection-menu', attributes: { role: 'menu', 'aria-label': 'Collection actions' }, dataset: { collectionMenu: rowKey } });
    if (items.length === 0) element.append(createElement(documentReference, 'div', { className: 'crucible-studio-empty-note', textContent: 'Create a collection first.' }));
    for (const [text, action] of items) {
      const item = createElement(documentReference, 'button', { type: 'button', className: 'crucible-studio-collection-menu-item', textContent: text, attributes: { role: 'menuitem' } });
      item.addEventListener('click', () => {
        menu = null;
        pendingFocus = { rowKey };
        sync();
        action();
      });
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
    const isCollection = rowKey.startsWith('c:');
    const foldKey = isCollection ? rowKey.slice(2) : rowKey === LOOSE_KEY ? LOOSE_KEY : null;
    const folded = foldKey !== null && session.folded.has(foldKey);
    if (event.key === 'ArrowDown') focusPrimary(rowKey, 1);
    else if (event.key === 'ArrowUp') focusPrimary(rowKey, -1);
    else if (event.key === 'ArrowRight' && foldKey !== null && folded) setFolded(foldKey, false);
    else if (event.key === 'ArrowLeft' && foldKey !== null && !folded) setFolded(foldKey, true);
    else if (event.key === 'ArrowLeft' && rowKey.startsWith('p:')) focusPrimary(`${rowKey.split(':')[1] === LOOSE_KEY ? LOOSE_KEY : `c:${rowKey.split(':')[1]}`}`);
    else if (event.key === 'F2' && isCollection) startRename(rowKey.slice(2));
    else if ((event.key === 'm' || event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && rowKey !== LOOSE_KEY) openMenu(rowKey);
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

  function restoreFocus(wanted) {
    if (!wanted) return;
    if (wanted.menuItem !== undefined) {
      tree.querySelector('.crucible-studio-collection-menu').children[wanted.menuItem]?.focus({ preventScroll: true });
      return;
    }
    const row = rowElements.get(wanted.rowKey);
    const target = wanted.buttonIndex === undefined ? primaryOf(row) : row?.children[wanted.buttonIndex];
    target?.focus({ preventScroll: true });
  }

  function focusedPosition() {
    const row = rowOf(documentReference.activeElement);
    if (!row || !tree.contains?.(row)) return null;
    return { rowKey: row.dataset.rowKey, buttonIndex: Array.from(row.children).indexOf(documentReference.activeElement) };
  }

  function sync() {
    const recipe = controller.exportRecipe();
    const { collections, loose } = collectionTreeOf(recipe);
    titleSpan.textContent = collections.length > 0 ? `Collections (${collections.length})` : 'Collections';
    emptyNote.hidden = collections.length > 0;
    tree.hidden = collections.length === 0;
    if (editor?.isOpen) return;
    const selected = new Set(selectedNodeIds());
    const lockContext = { nodeById: new Map(recipe.nodes.map(node => [node.id, node])), owners: lockOwnersOf(recipe.nodes) };
    const key = JSON.stringify([session.open, [...session.folded], menu, collections.map(collection => [collection.id, collection.label, collection.visible, collection.members.map(node => [node.id, `${nameOfNode(node)}:${node.visible ?? true}`, lockContext.owners.get(node.id) ?? '', node.properties?.locked === true])]), loose.map(node => [node.id, `${nameOfNode(node)}:${node.visible ?? true}`, lockContext.owners.get(node.id) ?? '', node.properties?.locked === true]), [...selected]]);
    if (key === lastKey) return;
    lastKey = key;
    setOpen(session.open);
    if (!session.open) return;
    const focused = pendingFocus ?? focusedPosition();
    pendingFocus = null;
    const rows = [];
    const rowMap = new Map();
    const add = (rowKey, element) => {
      if (menu?.rowKey === rowKey) element.append(buildMenu(rowKey, recipe));
      rows.push(element);
      rowMap.set(rowKey, element);
    };
    for (const collection of collections) {
      const folded = session.folded.has(collection.id);
      add(`c:${collection.id}`, buildCollectionRow(collection, folded));
      if (folded) continue;
      for (const node of collection.members) add(`p:${collection.id}:${node.id}`, buildPartRow(node, collection.id, selected.has(node.id), !collection.visible, lockContext));
    }
    if (collections.length > 0) {
      const folded = session.folded.has(LOOSE_KEY);
      add(LOOSE_KEY, buildLooseRow(loose.length, folded));
      if (!folded) for (const node of loose) add(`p:${LOOSE_KEY}:${node.id}`, buildPartRow(node, null, selected.has(node.id), false, lockContext));
    }
    rowElements = rowMap;
    tree.replaceChildren(...rows);
    const first = primaryOf(rows[0]);
    if (first) first.tabIndex = 0;
    for (const element of rowMap.values()) {
      const primary = primaryOf(element);
      if (primary && primary !== first) primary.tabIndex = -1;
    }
    restoreFocus(focused);
  }

  return Object.freeze({ element: root, sync, setOpen: nextOpen => { setOpen(nextOpen); sync(); } });
}

registerStudioStyle(`
.crucible-studio-collections {
  display: grid;
  gap: var(--studio-space-4);
  margin-block-start: var(--studio-space-8);
}
.crucible-studio-collections [hidden] { display: none; }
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
.crucible-studio-collections-body { display: grid; gap: var(--studio-space-4); }
.crucible-studio-collection-tree {
  display: grid;
  gap: var(--studio-space-4);
  --studio-tree-row-size: 28px;
}
.crucible-studio-collection-row { position: relative; flex-wrap: wrap; padding-inline-start: var(--studio-space-4); }
.crucible-studio-collection-row[data-level="1"]:not(:first-child) { margin-block-start: var(--studio-space-8); }
.crucible-studio-collection-row[data-level="2"] { padding-inline-start: calc(var(--studio-space-4) + 28px); }
.crucible-studio-collection-row[data-drop-target="true"] {
  background: color-mix(in srgb, var(--studio-accent) 22%, transparent);
  outline: 1px solid var(--studio-accent);
  outline-offset: -1px;
}
.crucible-studio-collection-row[data-dragging="true"] { opacity: 0.55; }
.crucible-studio-collection-row[data-selected="true"] { background: color-mix(in srgb, var(--studio-accent) 12%, transparent); }
.crucible-studio-collection-row[data-selected="true"] .crucible-studio-tree-select .crucible-studio-icon { color: var(--studio-accent); }
.crucible-studio-collection-row:has(> .crucible-studio-tree-select:focus-visible) { outline: 2px solid var(--studio-accent); outline-offset: -2px; }
.crucible-studio .crucible-studio-collection-row > button.crucible-studio-tree-select:focus-visible { outline: none; }
.crucible-studio-collection-row .crucible-studio-tree-select[data-hidden="true"] { color: var(--studio-muted); }
.crucible-studio-collection-row .crucible-studio-name-editor {
  position: absolute;
  inset-block: 0;
  inset-inline: calc(var(--studio-space-4) + 28px + var(--studio-space-8)) 104px;
  font-family: var(--studio-font);
  font-size: 12.5px;
}
.crucible-studio-collection-row .crucible-studio-name-field { flex: 1 1 auto; align-self: stretch; }
.crucible-studio button.crucible-studio-collection-fold,
.crucible-studio button.crucible-studio-collection-more,
.crucible-studio button.crucible-studio-collections-new {
  min-inline-size: 28px;
  inline-size: 28px;
  min-block-size: 28px;
}
.crucible-studio button.crucible-studio-collection-fold .crucible-studio-icon { transition: transform 120ms; }
.crucible-studio button.crucible-studio-collection-fold[data-folded="false"] .crucible-studio-icon { transform: rotate(90deg); }
.crucible-studio button.crucible-studio-collection-fold:focus-visible,
.crucible-studio button.crucible-studio-collection-more:focus-visible { outline-offset: -2px; }
.crucible-studio-collection-count { color: var(--studio-muted); font-size: 12px; min-inline-size: 16px; text-align: end; padding-inline: var(--studio-space-4); }
.crucible-studio button.crucible-studio-collection-more { opacity: 0; }
.crucible-studio-collection-row:hover button.crucible-studio-collection-more,
.crucible-studio-collection-row:focus-within button.crucible-studio-collection-more,
.crucible-studio button.crucible-studio-collection-more[aria-expanded="true"] { opacity: 1; }
.crucible-studio-collection-row button.crucible-studio-tree-eye { min-inline-size: 28px; inline-size: 28px; min-block-size: 28px; }
.crucible-studio-collection-row button.crucible-studio-tree-eye[data-icon],
.crucible-studio-collection-row button.crucible-studio-tree-lock[data-icon],
.crucible-studio-collection-row button.crucible-studio-collection-more[data-icon] { color: var(--studio-icon); }
.crucible-studio-collection-row button.crucible-studio-tree-lock[data-lock="own"] { color: var(--studio-text); }
.crucible-studio-collection-row button.crucible-studio-tree-lock[data-lock="inherited"] { color: var(--studio-muted); cursor: default; }
.crucible-studio-collection-row:hover .crucible-studio-tree-lock:not([data-lock="inherited"]),
.crucible-studio-collection-row:focus-within .crucible-studio-tree-lock:not([data-lock="inherited"]) { opacity: 1; }
.crucible-studio-collection-row:hover .crucible-studio-tree-eye,
.crucible-studio-collection-row:focus-within .crucible-studio-tree-eye,
.crucible-studio-collection-row .crucible-studio-tree-eye[data-hidden="true"] { opacity: 1; }
@media (hover: none) {
  .crucible-studio button.crucible-studio-collection-more,
  .crucible-studio-collection-row button.crucible-studio-tree-eye { opacity: 1; }
}
.crucible-studio-collection-menu {
  display: grid;
  flex: 0 0 100%;
  gap: var(--studio-space-4);
  margin-block: var(--studio-space-4);
  padding: var(--studio-space-8);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 6%, transparent);
}
.crucible-studio button.crucible-studio-collection-menu-item {
  justify-content: flex-start;
  min-block-size: 28px;
  padding: 0 var(--studio-space-8);
  border: 0;
  background: transparent;
  color: var(--studio-text);
  font-size: 12px;
  text-align: start;
}
.crucible-studio button.crucible-studio-collection-menu-item:hover { background: color-mix(in srgb, var(--studio-accent) 12%, transparent); }
.crucible-studio button.crucible-studio-collection-menu-item:focus-visible { outline: 2px solid var(--studio-accent); outline-offset: -2px; }
`);
