import { registerStudioStyle } from './studio-registry.js';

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

/** The visibility eye and the lock toggle of one Scene list row, in that order. */
export function createNodeRowButtons({ documentReference, createIconButton, controller, node, nodeById, owners }) {
  const hidden = node.visible === false;
  const eyeButton = createIconButton(documentReference, hidden ? 'eyeOff' : 'eye', `${hidden ? 'Show' : 'Hide'} ${nameOf(node)}`, {
    className: 'crucible-studio-tree-eye',
    dataset: { hidden: hidden ? 'true' : 'false' },
  });
  eyeButton.addEventListener('click', () => controller.updateNodeTransform(node.id, { visible: !(node.visible ?? true) }));
  return [eyeButton, createLockButton({ documentReference, createIconButton, controller, node, nodeById, owners })];
}

registerStudioStyle(`
.crucible-studio button.crucible-studio-tree-lock {
  min-inline-size: 28px;
  min-block-size: 28px;
  inline-size: 28px;
  opacity: 0;
}
.crucible-studio button.crucible-studio-tree-lock:focus-visible { outline-offset: -2px; }
.crucible-studio-tree-row:hover .crucible-studio-tree-lock:not([data-lock="inherited"]),
.crucible-studio-tree-row:focus-within .crucible-studio-tree-lock:not([data-lock="inherited"]),
.crucible-studio button.crucible-studio-tree-lock[data-lock="own"],
.crucible-studio button.crucible-studio-tree-lock[data-lock="inherited"] { opacity: 1; }
/* The idle eye and lock use the label-icon token; the plain button rule would set the muted colour over them. */
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-eye[data-icon],
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-lock[data-icon] { color: var(--studio-icon); }
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-eye[data-icon]:hover,
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-lock[data-icon]:hover { color: var(--studio-text); }
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-lock[data-lock="own"] { color: var(--studio-text); }
/* Locked by a part above: always visible, in the muted text colour (at least 4.9:1 on the row in both themes), and not pressable. */
.crucible-studio .crucible-studio-tree .crucible-studio-tree-row button.crucible-studio-tree-lock[data-lock="inherited"] { color: var(--studio-muted); cursor: default; }
@media (hover: none) {
  .crucible-studio button.crucible-studio-tree-lock[data-lock="none"] { opacity: 1; }
}
`);
