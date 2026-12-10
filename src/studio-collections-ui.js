// Collapsible Collections manager mounted in the Studio outliner dock.
import { registerStudioStyle } from './studio-registry.js';

const MAXIMUM_COLLECTIONS = 32;
const MAXIMUM_NODE_COLLECTIONS = 4;

registerStudioStyle(`
.crucible-studio-collections {
  display: grid;
  gap: var(--studio-space-4);
  margin-block-start: var(--studio-space-4);
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
}
.crucible-studio-collections [hidden] {
  display: none;
}
.crucible-studio button.crucible-studio-collections-head {
  display: grid;
  grid-template-columns: 14px 14px minmax(0, 1fr);
  align-items: center;
  justify-items: start;
  gap: var(--studio-space-4);
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--studio-text);
  font-family: var(--studio-font-heading);
  font-size: 12px;
  font-weight: 600;
  text-align: start;
  cursor: pointer;
}
.crucible-studio button.crucible-studio-collections-head:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
  border-radius: 6px;
}
.crucible-studio-collections[data-open="true"] .crucible-studio-collections-head .crucible-studio-chevron {
  transform: rotate(90deg);
}
.crucible-studio-collections-body {
  display: grid;
  gap: var(--studio-space-4);
  padding-block-start: var(--studio-space-4);
}
.crucible-studio-collections-list {
  display: grid;
  gap: var(--studio-space-4);
}
.crucible-studio-collections-row {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-collections-name {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--studio-text);
}
.crucible-studio-collections-add {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--studio-space-4);
}
`);

function slugCollectionId(label, existingIds) {
  const stem = String(label || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'collection';
  const base = stem.slice(0, 48);
  if (!existingIds.has(base)) {
    return base;
  }
  for (let suffix = 2; suffix <= 999; suffix += 1) {
    const candidate = `${base.slice(0, 48 - String(suffix).length - 1)}-${suffix}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
  return `collection-${Date.now()}`;
}

/**
 * Mounts a collapsible Collections manager inside the Scene outliner dock.
 */
export function mountCollectionsPanel({
  documentReference,
  createElement,
  createIcon,
  container,
  controller,
  loadAgentSceneModules,
  selectedNodeIds,
  announce,
  announceError,
}) {
  let open = false;
  const body = createElement(documentReference, 'div', { className: 'crucible-studio-collections-body', hidden: true });
  const list = createElement(documentReference, 'div', { className: 'crucible-studio-collections-list' });
  const nameInput = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-input',
    placeholder: 'Collection name',
    attributes: { 'aria-label': 'New collection name', maxlength: '64' },
    dataset: { collectionNameInput: 'true' },
  });
  const addButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-inline-button',
    textContent: 'Add',
    dataset: { collectionAdd: 'true' },
  });
  const addRow = createElement(documentReference, 'div', { className: 'crucible-studio-collections-add' }, nameInput, addButton);
  const titleSpan = createElement(documentReference, 'span', { textContent: 'Collections' });
  const chevron = createIcon(documentReference, 'chevron');
  chevron.classList?.add('crucible-studio-chevron');
  const toggleButton = createElement(
    documentReference,
    'button',
    {
      type: 'button',
      className: 'crucible-studio-collections-head',
      attributes: { 'aria-expanded': 'false' },
      dataset: { collectionsToggle: 'true' },
    },
    chevron,
    createIcon(documentReference, 'scene'),
    titleSpan,
  );
  body.append(list, addRow);
  const root = createElement(
    documentReference,
    'section',
    {
      className: 'crucible-studio-collections',
      dataset: { open: 'false', collectionsPanel: 'true' },
      attributes: { 'aria-label': 'Collections' },
    },
    toggleButton,
    body,
  );
  container?.append(root);

  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    root.dataset.open = open ? 'true' : 'false';
    toggleButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) body.removeAttribute('hidden');
    else body.setAttribute('hidden', '');
    body.hidden = !open;
  }

  toggleButton.addEventListener('click', () => {
    setOpen(!open);
  });

  async function applyCollectionOperations(operations, notice) {
    try {
      await loadAgentSceneModules?.(operations);
      controller.applyImportOperations(operations, { detail: { kind: 'topology' } });
      if (notice) announce(notice, undefined, 'success', { quiet: true });
      sync();
    } catch (error) {
      announceError(error?.message || 'Collection edit failed.');
    }
  }

  function createCollection() {
    const label = String(nameInput.value || '').trim();
    if (!label) {
      announceError('Enter a collection name before adding one.');
      return;
    }
    const recipe = controller.scene.exportRecipe();
    const existing = Array.isArray(recipe.collections) ? recipe.collections : [];
    if (existing.length >= MAXIMUM_COLLECTIONS) {
      announceError(`Scene already uses ${MAXIMUM_COLLECTIONS} collections.`);
      return;
    }
    const existingIds = new Set(existing.map(item => item.id));
    const id = slugCollectionId(label, existingIds);
    const nextCollections = [...existing, { id, label, visible: true }];
    nameInput.value = '';
    void applyCollectionOperations([{ type: 'set-collections', collections: nextCollections }], `Added collection ${label}`);
  }

  addButton.addEventListener('click', createCollection);
  nameInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      createCollection();
    }
  });

  function toggleVisibility(collectionId) {
    const recipe = controller.scene.exportRecipe();
    const existing = Array.isArray(recipe.collections) ? recipe.collections : [];
    const nextCollections = existing.map(item => (
      item.id === collectionId ? { ...item, visible: item.visible === false } : item
    ));
    void applyCollectionOperations([{ type: 'set-collections', collections: nextCollections }]);
  }

  function toggleAssignSelected(collectionId) {
    const targets = selectedNodeIds();
    if (targets.length === 0) {
      announceError('Select at least one object to assign it to a collection.');
      return;
    }
    const recipe = controller.scene.exportRecipe();
    const nodesById = new Map(recipe.nodes.map(node => [node.id, node]));
    const targetNodes = targets.map(id => nodesById.get(id)).filter(Boolean);
    if (targetNodes.length === 0) return;
    const allAssigned = targetNodes.every(node => Array.isArray(node.collections) && node.collections.includes(collectionId));
    const operations = [];
    for (const node of targetNodes) {
      const current = Array.isArray(node.collections) ? node.collections : [];
      if (allAssigned) {
        const next = current.filter(id => id !== collectionId);
        operations.push({ type: 'set-node', id: node.id, collections: next.length > 0 ? next : null });
      } else if (!current.includes(collectionId)) {
        if (current.length >= MAXIMUM_NODE_COLLECTIONS) {
          announceError(`${node.label || node.id} already belongs to ${MAXIMUM_NODE_COLLECTIONS} collections.`);
          return;
        }
        operations.push({ type: 'set-node', id: node.id, collections: [...current, collectionId] });
      }
    }
    if (operations.length === 0) return;
    void applyCollectionOperations(operations, allAssigned ? 'Removed from collection' : 'Assigned to collection');
  }

  function removeCollection(collectionId) {
    const recipe = controller.scene.exportRecipe();
    const existing = Array.isArray(recipe.collections) ? recipe.collections : [];
    const remaining = existing.filter(item => item.id !== collectionId);
    const operations = [];
    for (const node of recipe.nodes) {
      if (Array.isArray(node.collections) && node.collections.includes(collectionId)) {
        const next = node.collections.filter(id => id !== collectionId);
        operations.push({ type: 'set-node', id: node.id, collections: next.length > 0 ? next : null });
      }
    }
    operations.push({ type: 'set-collections', collections: remaining.length > 0 ? remaining : null });
    void applyCollectionOperations(operations, 'Removed collection');
  }

  function sync() {
    const recipe = controller.scene.exportRecipe();
    const collections = Array.isArray(recipe.collections) ? recipe.collections : [];
    titleSpan.textContent = collections.length > 0 ? `Collections (${collections.length})` : 'Collections';
    const selectedIds = selectedNodeIds();
    const nodesById = new Map(recipe.nodes.map(node => [node.id, node]));
    const selectedNodes = selectedIds.map(id => nodesById.get(id)).filter(Boolean);
    list.replaceChildren();
    if (collections.length === 0) {
      list.append(createElement(documentReference, 'div', { className: 'crucible-studio-empty-note', textContent: 'No collections yet.' }));
      return;
    }
    for (const collection of collections) {
      const visible = collection.visible !== false;
      const assigned = selectedNodes.length > 0 && selectedNodes.every(node => Array.isArray(node.collections) && node.collections.includes(collection.id));
      const visButton = createElement(
        documentReference,
        'button',
        {
          type: 'button',
          className: 'crucible-studio-icon-button',
          attributes: { 'aria-label': `${visible ? 'Hide' : 'Show'} collection ${collection.label || collection.id}`, 'aria-pressed': String(visible) },
          dataset: { collectionVisibility: collection.id },
        },
        createIcon(documentReference, visible ? 'eye' : 'eyeOff'),
      );
      visButton.addEventListener('click', () => toggleVisibility(collection.id));

      const assignButton = createElement(documentReference, 'button', {
        type: 'button',
        className: 'crucible-studio-inline-button',
        textContent: assigned ? 'In' : 'Assign',
        disabled: selectedNodes.length === 0,
        attributes: { 'aria-pressed': String(assigned), title: 'Assign or remove selected objects' },
        dataset: { collectionAssign: collection.id },
      });
      assignButton.addEventListener('click', () => toggleAssignSelected(collection.id));

      const deleteButton = createElement(
        documentReference,
        'button',
        {
          type: 'button',
          className: 'crucible-studio-icon-button',
          attributes: { 'aria-label': `Delete collection ${collection.label || collection.id}` },
          dataset: { collectionDelete: collection.id },
        },
        createIcon(documentReference, 'close'),
      );
      deleteButton.addEventListener('click', () => removeCollection(collection.id));

      const row = createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-collections-row', dataset: { collectionId: collection.id } },
        visButton,
        createElement(documentReference, 'span', { className: 'crucible-studio-collections-name', textContent: collection.label || collection.id }),
        assignButton,
        deleteButton,
      );
      list.append(row);
    }
  }

  return Object.freeze({ element: root, sync, setOpen });
}
