// The pivot picker: what a rotation or a scale of several selected parts turns around. The maths is the library's
// `pivotForSelection` (src/snap-targets.js), loaded on first use by a dynamic import, the same file `loadSnapTargets()` in mesh.js loads (importing mesh.js here would put all of it in the Studio bundle). The group is one more entry of
// the transform bar, like Orientation. The stored result of a drag is ordinary per-part translation, rotation and scale.
import { attachBarPopover } from './studio-bar-popover.js';
import { buildNodeWorldMatrices } from './studio-parenting.js';

export const TRANSFORM_PIVOT_CHOICES = Object.freeze([
  Object.freeze({ id: 'active', label: 'Active part', icon: 'select', hint: 'The last part you picked' }),
  Object.freeze({ id: 'bounds-center', label: 'Selection centre', icon: 'frame', hint: 'The middle of the box around the selection' }),
  Object.freeze({ id: 'median', label: 'Average of origins', icon: 'group', hint: 'The average of the parts\' origins' }),
  Object.freeze({ id: 'individual', label: 'Each part\'s origin', icon: 'box', hint: 'Every part turns about its own origin' }),
]);
export const TRANSFORM_PIVOT_IDS = Object.freeze(TRANSFORM_PIVOT_CHOICES.map(choice => choice.id));
const SHARED_MODES = Object.freeze(['bounds-center', 'median']);

/**
 * The single world point a selection turns around, or null when the active part's own pivot stands (mode `active` or
 * `individual`, one root only, or the helpers not loaded yet). `roots` are `{ id, origin, bounds }` in selection order.
 */
export function sharedPivotFor({ mode, roots, activeId, helpers }) {
  if (!SHARED_MODES.includes(mode) || roots.length < 2 || !helpers) return null;
  return helpers.pivotForSelection({ mode, parts: roots, activeId });
}

function signatureOf(matrices, roots, activeId, mode) {
  return JSON.stringify([mode, activeId, roots.map(id => [id, Array.from(matrices.get(id) ?? [])])]);
}

/**
 * What the controller asks while a drag runs: `worldPivot()` (where the handles stand) and `ownOrigins()`. During a rotate or
 * scale drag the pivot stays where the drag began, so the handles do not wander as the parts turn.
 */
export function createPivotSource({ controller, readMode, onReady = () => {} }) {
  let helpers = null;
  let loading = false;
  let cache = { signature: '', point: null };
  const ensureHelpers = () => {
    if (helpers || loading) return;
    loading = true;
    import('./snap-targets.js').then(module => { helpers = module; onReady(); }, () => { loading = false; });
  };
  function compute(mode) {
    if (controller.selectedNodeIds.length < 2) return null;
    const recipe = controller.scene.exportRecipe();
    const matrices = buildNodeWorldMatrices(recipe.nodes);
    const rootIds = controller.selectionRoots();
    const signature = signatureOf(matrices, rootIds, controller.selectedNodeId, mode);
    if (signature === cache.signature) return cache.point;
    const roots = rootIds.map(id => {
      const matrix = matrices.get(id);
      return { id, origin: [matrix[12], matrix[13], matrix[14]], bounds: controller.nodeBounds(id) ?? undefined };
    });
    cache = { signature, point: sharedPivotFor({ mode, roots, activeId: controller.selectedNodeId, helpers }) };
    return cache.point;
  }
  let held = null;
  return {
    worldPivot() {
      const mode = readMode();
      if (!SHARED_MODES.includes(mode)) return null;
      ensureHelpers();
      if (!helpers) return null;
      const holding = controller.dragging && controller.tool !== 'translate';
      if (holding && held) return held;
      const point = compute(mode);
      held = holding ? held : point;
      return point;
    },
    ownOrigins: () => readMode() === 'individual',
  };
}

/**
 * The transform bar group: one button naming the current pivot, and a list of the four choices under it. It installs the
 * pivot source on the controller and takes it off again when the bar is disposed.
 */
export function createPivotGroup({ createIconButton, createIcon, preferences, setPreferences, controller, keyLabel = () => '' }) {
  return ({ documentReference, bar }) => {
    const readMode = () => (TRANSFORM_PIVOT_IDS.includes(preferences().transformPivot) ? preferences().transformPivot : 'active');
    const button = createIconButton(documentReference, 'select', 'Pivot', { dataset: { transformBar: 'pivot' }, attributes: { 'aria-haspopup': 'true' } });
    const name = documentReference.createElement('span');
    name.className = 'crucible-studio-transform-readout';
    name.setAttribute('aria-hidden', 'true');
    const panel = documentReference.createElement('div');
    panel.className = 'crucible-studio-bar-popover crucible-studio-island';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Pivot');
    const popover = attachBarPopover({ documentReference, bar, button, panel, opens: 'below' });
    const title = documentReference.createElement('p');
    title.className = 'crucible-studio-bar-popover-title';
    title.textContent = 'Rotate and scale around';
    const choiceButtons = TRANSFORM_PIVOT_CHOICES.map(choice => {
      const choiceButton = documentReference.createElement('button');
      choiceButton.type = 'button';
      choiceButton.className = 'crucible-studio-bar-choice';
      choiceButton.dataset.choice = choice.id;
      choiceButton.title = choice.hint;
      const text = documentReference.createElement('span');
      text.textContent = choice.label;
      choiceButton.append(createIcon(choice.icon), text);
      choiceButton.addEventListener('click', () => {
        setPreferences({ transformPivot: choice.id });
        popover.setOpen(false);
        button.focus();
      });
      return choiceButton;
    });
    const note = documentReference.createElement('p');
    note.className = 'crucible-studio-bar-popover-note';
    note.textContent = 'With one part selected, it turns about its own origin.';
    panel.append(title, ...choiceButtons, note);

    const source = createPivotSource({ controller, readMode, onReady: () => controller.pivotHook && sync() });
    controller.pivotHook.source = source;
    let shown = '';
    function sync() {
      const current = TRANSFORM_PIVOT_CHOICES.find(choice => choice.id === readMode());
      if (current.id === shown) return;
      shown = current.id;
      button.replaceChildren(createIcon(current.icon), name);
      button.dataset.icon = current.icon;
      name.textContent = current.label;
      const label = `Pivot: ${current.label}. ${current.hint}`;
      button.setAttribute('aria-label', label);
      button.title = label;
      for (const choiceButton of choiceButtons) choiceButton.setAttribute('aria-pressed', String(choiceButton.dataset.choice === current.id));
    }
    return {
      elements: [button, panel],
      sync,
      dispose() {
        popover.dispose();
        if (controller.pivotHook.source === source) controller.pivotHook.source = null;
      },
    };
  };
}
