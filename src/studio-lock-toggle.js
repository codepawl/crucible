import { registerStudioStyle } from './studio-registry.js';
import { inheritedFlagOwner, nodeUnrenderedCollectionId, unrenderedCollectionIds } from './scene-collections.js';

// The lock toggle of a Scene list row (#3887). A person locks a node so that no agent call can change it; the lock is
// `properties.locked: true` on the node, the same shape setPartsLocked writes, and it covers every descendant.
// The toggle is an ordinary recipe edit with no agent actor, so it is one undo step.

const LOCK_KEY = 'locked';

const isLockedNode = node => node.properties?.[LOCK_KEY] === true;

/** Node ID to the ID of the nearest locked ancestor, for every node under a lock whose own flag is off. A node that is locked itself maps to itself. */
export function lockOwnersOf(nodes) {
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const owners = new Map();
  for (const node of nodes) {
    const visited = new Set();
    let cursor = node;
    while (cursor && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      if (isLockedNode(cursor)) {
        owners.set(node.id, cursor.id);
        break;
      }
      cursor = nodeById.get(cursor.parent);
    }
  }
  return owners;
}

/** The set-node operation that locks or unlocks one node: unlocking removes the key, it never leaves `locked: false`. */
export function lockOperationFor(node, locked) {
  const { [LOCK_KEY]: removed, ...others } = node.properties ?? {};
  return { type: 'set-node', id: node.id, properties: locked ? { ...others, [LOCK_KEY]: true } : others };
}

/** What a row shows for one node: 'own' when it is locked itself, 'inherited' under a locked ancestor, else 'none'. */
export function lockStateOf(node, owners) {
  if (isLockedNode(node)) return 'own';
  return owners.has(node.id) ? 'inherited' : 'none';
}

const nameOf = node => node.label ?? node.id;

/** What a row must rebuild on: the state, and for an inherited lock the name of the ancestor its title shows. */
export function lockKeyOf(node, { nodeById, owners }) {
  const owner = nodeById.get(owners.get(node.id));
  return `${lockStateOf(node, owners)}:${owner?.id ?? ''}:${owner ? nameOf(owner) : ''}`;
}

function createLockButton({ documentReference, createIconButton, controller, node, nodeById, owners }) {
  const state = lockStateOf(node, owners);
  const owner = nodeById.get(owners.get(node.id));
  const ownerName = owner ? nameOf(owner) : '';
  const label = state === 'inherited'
    ? `${nameOf(node)} is locked because ${ownerName} is locked`
    : `${state === 'own' ? 'Unlock' : 'Lock'} ${nameOf(node)}${state === 'own' ? '' : ' against agent changes'}`;
  const button = createIconButton(documentReference, 'lock', label, {
    className: 'crucible-studio-tree-lock',
    attributes: { title: label },
    dataset: { lock: state },
  });
  if (state === 'inherited') {
    button.setAttribute('aria-disabled', 'true');
    return button;
  }
  button.setAttribute('aria-pressed', state === 'own' ? 'true' : 'false');
  button.addEventListener('click', () => {
    const current = controller.exportRecipe().nodes.find(candidate => candidate.id === node.id);
    if (!current) return;
    const locking = !isLockedNode(current);
    controller.changeAsStep(`${locking ? 'Lock' : 'Unlock'} ${nameOf(current)}`, () => {
      controller.applyImportOperations([lockOperationFor(current, locking)], { detail: { kind: 'look' } });
    });
  });
  return button;
}

/** Node ID to its governing unrendered collection record (own collection or nearest unrendered ancestor). */
export function renderOwnersOf(recipe) {
  const collections = recipe?.collections ?? [];
  const unrenderedIds = unrenderedCollectionIds(collections);
  const owners = new Map();
  if (unrenderedIds.size === 0 || !Array.isArray(recipe?.nodes)) return owners;
  const nodesById = new Map(recipe.nodes.map(node => [node.id, node]));
  for (const node of recipe.nodes) {
    const memberId = nodeUnrenderedCollectionId(node, unrenderedIds, nodesById);
    if (!memberId) continue;
    owners.set(node.id, inheritedFlagOwner(collections, memberId, 'render') ?? { id: memberId });
  }
  return owners;
}

/** What a row render toggle shows: 'own' when properties.render is false, 'inherited' via collection, else 'on'. */
export function nodeRenderStateOf(node, renderOwners) {
  if (node?.properties?.render === false) return 'own';
  return renderOwners?.has(node?.id) ? 'inherited' : 'on';
}

/** What a row must rebuild on for its render state and governing unrendered collection label. */
export function renderKeyOf(node, { renderOwners } = {}) {
  const owner = renderOwners?.get(node.id);
  return `${nodeRenderStateOf(node, renderOwners)}:${owner?.id ?? ''}:${owner ? nameOf(owner) : ''}`;
}

/** Row button context (lock and collection render owners) built once per outliner sync. */
export function rowButtonsContextOf(recipe) {
  const nodes = recipe?.nodes ?? [];
  return { nodeById: new Map(nodes.map(node => [node.id, node])), owners: lockOwnersOf(nodes), renderOwners: renderOwnersOf(recipe) };
}

/** Combined row key for lock and render state changes. */
export function nodeRowKeyOf(node, context) {
  return `${lockKeyOf(node, context)}:${renderKeyOf(node, context)}`;
}

function createRenderButton({ documentReference, createIconButton, controller, node, renderOwners }) {
  const state = nodeRenderStateOf(node, renderOwners);
  const owner = renderOwners?.get(node.id);
  const ownerName = owner ? nameOf(owner) : '';
  const label = state === 'inherited'
    ? `${nameOf(node)} is skipped in renders because collection ${ownerName} has render off`
    : `${state === 'own' ? 'Show' : 'Skip'} ${nameOf(node)} in renders`;
  const button = createIconButton(documentReference, state === 'on' ? 'image' : 'imageOff', label, {
    className: 'crucible-studio-tree-render',
    attributes: { title: label },
    dataset: { render: state },
  });
  if (state === 'inherited') {
    button.setAttribute('aria-disabled', 'true');
    return button;
  }
  button.setAttribute('aria-pressed', state === 'own' ? 'false' : 'true');
  button.addEventListener('click', () => {
    const current = controller.exportRecipe?.().nodes.find(candidate => candidate.id === node.id) ?? node;
    const turningOn = current.properties?.render === false;
    const apply = () => controller.applyImportOperations(
      [{ type: 'operator', name: 'set-display', parts: [current.id], render: turningOn }],
      { detail: { kind: 'topology' } },
    );
    if (typeof controller.changeAsStep === 'function') {
      controller.changeAsStep(`${turningOn ? 'Show' : 'Skip'} ${nameOf(current)} in renders`, apply);
    } else {
      apply();
    }
  });
  return button;
}

/** The visibility eye, render toggle, and lock toggle of one Scene list row, in that order. */
export function createNodeRowButtons({ documentReference, createIconButton, controller, node, nodeById, owners, renderOwners }) {
  const hidden = node.visible === false;
  const eyeButton = createIconButton(documentReference, hidden ? 'eyeOff' : 'eye', `${hidden ? 'Show' : 'Hide'} ${nameOf(node)}`, {
    className: 'crucible-studio-tree-eye',
    dataset: { hidden: hidden ? 'true' : 'false' },
  });
  eyeButton.addEventListener('click', () => controller.updateNodeTransform(node.id, { visible: !(node.visible ?? true) }));
  return [
    eyeButton,
    createRenderButton({ documentReference, createIconButton, controller, node, renderOwners }),
    createLockButton({ documentReference, createIconButton, controller, node, nodeById, owners }),
  ];
}

registerStudioStyle(`
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-eye,
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-render,
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-lock {
  min-inline-size: var(--studio-space-24);
  inline-size: var(--studio-space-24);
  padding: 0;
}
.crucible-studio button.crucible-studio-tree-render,
.crucible-studio button.crucible-studio-tree-lock {
  min-inline-size: 28px;
  min-block-size: 28px;
  inline-size: 28px;
  opacity: 0;
}
.crucible-studio button.crucible-studio-tree-render:focus-visible,
.crucible-studio button.crucible-studio-tree-lock:focus-visible { outline-offset: -2px; }
.crucible-studio-tree-row:hover .crucible-studio-tree-render,
.crucible-studio-tree-row:focus-within .crucible-studio-tree-render,
.crucible-studio-tree-row[data-selected="true"] .crucible-studio-tree-render,
.crucible-studio button.crucible-studio-tree-render[data-render="own"],
.crucible-studio button.crucible-studio-tree-render[data-render="inherited"],
.crucible-studio-tree-row:hover .crucible-studio-tree-lock:not([data-lock="inherited"]),
.crucible-studio-tree-row:focus-within .crucible-studio-tree-lock:not([data-lock="inherited"]),
.crucible-studio button.crucible-studio-tree-lock[data-lock="own"],
.crucible-studio button.crucible-studio-tree-lock[data-lock="inherited"] { opacity: 1; }
/* The idle eye, render toggle, and lock use the label-icon token; the plain button rule would set the muted colour over them. */
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-eye[data-icon],
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-render[data-icon],
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-lock[data-icon] { color: var(--studio-icon); }
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-eye[data-icon]:hover,
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-render[data-icon]:hover,
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-lock[data-icon]:hover { color: var(--studio-text); }
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-render[data-render="own"],
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-lock[data-lock="own"] { color: var(--studio-text); }
/* Inherited off/locked by an ancestor: always visible, in the muted text colour (at least 4.9:1 on the row in both themes), and not pressable. */
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-render[data-render="inherited"],
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-lock[data-lock="inherited"] { color: var(--studio-muted); cursor: default; }
@media (hover: none) {
  .crucible-studio button.crucible-studio-tree-render[data-render="on"],
  .crucible-studio button.crucible-studio-tree-lock[data-lock="none"] { opacity: 1; }
}
`);
