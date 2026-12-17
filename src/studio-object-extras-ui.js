// Collapsible Object Render & Display flags (holdout, shadowCatcher, shadowOnly, decal, depthLayer, billboard) and Relations UI.
// UI constants stay lightweight here so entry:studio keeps lazy relations/billboard solvers out of the initial bundle.
import { createPropertyLine, createSwitchLine } from './studio-property-panel.js';
import { registerStudioStyle } from './studio-registry.js';
import { syncSelectMixedOption } from './studio-multi-edit.js';
import { nodeGeometrySpec, nodeHasGeometry } from './studio-own-mesh.js';

const LEVEL_FACES = Object.freeze(['bottom', 'center', 'top']);
const RELATION_KINDS = Object.freeze(['attach', 'flush', 'align', 'centered', 'gap', 'level', 'connect']);
const RELATION_SIDES = Object.freeze(['+x', '-x', '+y', '-y', '+z', '-z']);
const MAXIMUM_RELATIONS_PER_NODE = 8;
const MAXIMUM_DEPTH_LAYER = 4;
const DISPLAY_CHOICES = Object.freeze([['solid', 'Textured'], ['wire', 'Wire'], ['bounds', 'Bounds']]);
const BILLBOARD_HEIGHT_MIN = 0.002;
const BILLBOARD_HEIGHT_MAX = 1;

registerStudioStyle(`
.crucible-studio-object-extras {
  display: grid;
  gap: var(--studio-space-8);
  padding-block-start: var(--studio-space-8);
}
.crucible-studio-object-extras [hidden] {
  display: none;
}
.crucible-studio-extras-group {
  display: grid;
  gap: var(--studio-space-4);
  padding: var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
}
.crucible-studio button.crucible-studio-extras-title {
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
.crucible-studio button.crucible-studio-extras-title:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
  border-radius: 6px;
}
.crucible-studio-extras-group[data-open="true"] .crucible-studio-extras-title .crucible-studio-chevron {
  transform: rotate(90deg);
}
.crucible-studio-extras-body {
  display: grid;
  gap: var(--studio-space-4);
  padding-block-start: var(--studio-space-4);
}
.crucible-studio-relation-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--studio-space-4);
  font-size: 12px;
}
`);

const ALIGN_AXES = Object.freeze(['x', 'y', 'z']);
const ALIGN_ATS = Object.freeze(['min', 'center', 'max']);
const CENTERED_AXIS_SETS = Object.freeze([
  { id: 'xz', label: 'X & Z' },
  { id: 'xy', label: 'X & Y' },
  { id: 'yz', label: 'Y & Z' },
  { id: 'xyz', label: 'All (X, Y, Z)' },
]);

function summarizeRelation(relation) {
  if (relation.kind === 'level') {
    return `level ${relation.at} @ y=${relation.y ?? 0}`;
  }
  if (relation.kind === 'attach' || relation.kind === 'flush' || relation.kind === 'gap') {
    return `${relation.kind} -> ${relation.to} (${relation.side})`;
  }
  if (relation.kind === 'align') {
    return `align ${relation.axis}:${relation.at} -> ${relation.to}`;
  }
  if (relation.kind === 'centered') {
    const axes = Array.isArray(relation.axes) ? relation.axes.join('') : 'xz';
    return `centered (${axes}) -> ${relation.to}`;
  }
  return `connect ${relation.fromPort} -> ${relation.to}.${relation.toPort}`;
}

function createCollapsibleSection({ documentReference, createElement, createIcon, id, title, iconName }) {
  let open = false;
  const body = createElement(documentReference, 'div', { className: 'crucible-studio-extras-body', hidden: true });
  const chevron = createIcon(documentReference, 'chevron');
  chevron.classList?.add('crucible-studio-chevron');
  const titleSpan = createElement(documentReference, 'span', { textContent: title });
  const button = createElement(
    documentReference,
    'button',
    {
      type: 'button',
      className: 'crucible-studio-extras-title',
      attributes: { 'aria-expanded': 'false' },
      dataset: { extrasSectionToggle: id },
    },
    chevron,
    createIcon(documentReference, iconName),
    titleSpan,
  );
  const group = createElement(
    documentReference,
    'section',
    { className: 'crucible-studio-extras-group', dataset: { open: 'false', extrasSection: id } },
    button,
    body,
  );
  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    group.dataset.open = open ? 'true' : 'false';
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) body.removeAttribute('hidden');
    else body.setAttribute('hidden', '');
    body.hidden = !open;
  }
  button.addEventListener('click', () => setOpen(!open));
  return { group, body, setOpen, titleSpan };
}

/**
 * Mounts Render & Display (holdout, shadowCatcher, shadowOnly, decal, depthLayer, billboard)
 * and Spatial Relations sections inside the Object inspector.
 */
export function mountObjectExtrasPanel({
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
  const root = createElement(documentReference, 'div', { className: 'crucible-studio-object-extras', dataset: { objectExtrasPanel: 'true' } });
  const renderSection = createCollapsibleSection({
    documentReference,
    createElement,
    createIcon,
    id: 'object-render',
    title: 'Render & Display',
    iconName: 'eye',
  });
  const relationsSection = createCollapsibleSection({
    documentReference,
    createElement,
    createIcon,
    id: 'object-relations',
    title: 'Relations',
    iconName: 'link',
  });

  const displaySelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', dataset: { nodeDisplay: 'true' }, attributes: { 'aria-label': 'Display' } },
    ...DISPLAY_CHOICES.map(([value, label]) => createElement(documentReference, 'option', { value, textContent: label })),
  );
  const displayLine = createPropertyLine(documentReference, createElement, 'Display', displaySelect);
  const selectableSwitch = createSwitchLine(documentReference, createElement, 'Selectable');
  const showInRendersSwitch = createSwitchLine(documentReference, createElement, 'Show in renders');
  const holdoutSwitch = createSwitchLine(documentReference, createElement, 'Holdout');
  const shadowCatcherSwitch = createSwitchLine(documentReference, createElement, 'Shadow catcher');
  const shadowOnlySwitch = createSwitchLine(documentReference, createElement, 'Shadow only');
  const decalSwitch = createSwitchLine(documentReference, createElement, 'Decal');
  const depthLayerSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', dataset: { nodeDepthLayer: 'true' }, attributes: { 'aria-label': 'Depth layer' } },
    ...Array.from({ length: MAXIMUM_DEPTH_LAYER + 1 }, (_, value) => createElement(documentReference, 'option', { value: String(value), textContent: String(value) })),
  );
  const depthLayerLine = createPropertyLine(documentReference, createElement, 'Depth layer', depthLayerSelect);

  const billboardSwitch = createSwitchLine(documentReference, createElement, 'Billboard');
  const billboardHeightInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    min: String(BILLBOARD_HEIGHT_MIN),
    max: String(BILLBOARD_HEIGHT_MAX),
    step: '0.01',
    value: '0.08',
    dataset: { billboardScreenHeight: 'true' },
    attributes: { 'aria-label': 'Billboard height' },
  });
  const billboardHeightLine = createPropertyLine(documentReference, createElement, 'Screen height', billboardHeightInput);
  const billboardTopSwitch = createSwitchLine(documentReference, createElement, 'Always on top');
  const billboardFields = createElement(documentReference, 'div', { hidden: true }, billboardHeightLine, billboardTopSwitch.line);

  renderSection.body.append(
    displayLine,
    selectableSwitch.line,
    showInRendersSwitch.line,
    holdoutSwitch.line,
    shadowCatcherSwitch.line,
    shadowOnlySwitch.line,
    decalSwitch.line,
    depthLayerLine,
    billboardSwitch.line,
    billboardFields,
  );

  // Relations controls
  const relationList = createElement(documentReference, 'div', { className: 'crucible-studio-collections-list' });
  const kindSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', value: RELATION_KINDS[0], dataset: { relationKind: 'true' }, attributes: { 'aria-label': 'Relation kind' } },
    ...RELATION_KINDS.map(kind => createElement(documentReference, 'option', { value: kind, textContent: kind })),
  );
  const targetSelect = createElement(documentReference, 'select', {
    className: 'crucible-studio-select',
    dataset: { relationTarget: 'true' },
    attributes: { 'aria-label': 'Relation target' },
  });
  const sideSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', value: RELATION_SIDES[0], dataset: { relationSide: 'true' }, attributes: { 'aria-label': 'Relation side' } },
    ...RELATION_SIDES.map(side => createElement(documentReference, 'option', { value: side, textContent: side })),
  );
  const axisSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', value: ALIGN_AXES[0], dataset: { relationAxis: 'true' }, attributes: { 'aria-label': 'Align axis' } },
    ...ALIGN_AXES.map(axis => createElement(documentReference, 'option', { value: axis, textContent: axis })),
  );
  const alignAtSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', value: ALIGN_ATS[0], dataset: { relationAlignAt: 'true' }, attributes: { 'aria-label': 'Align point' } },
    ...ALIGN_ATS.map(at => createElement(documentReference, 'option', { value: at, textContent: at })),
  );
  const centeredSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', value: CENTERED_AXIS_SETS[0].id, dataset: { relationCenteredAxes: 'true' }, attributes: { 'aria-label': 'Centered axes' } },
    ...CENTERED_AXIS_SETS.map(item => createElement(documentReference, 'option', { value: item.id, textContent: item.label })),
  );
  const levelAtSelect = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-select', value: LEVEL_FACES[0], dataset: { relationLevelAt: 'true' }, attributes: { 'aria-label': 'Level face' } },
    ...LEVEL_FACES.map(face => createElement(documentReference, 'option', { value: face, textContent: face })),
  );
  const levelYInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    step: '0.1',
    value: '0',
    dataset: { relationLevelY: 'true' },
    attributes: { 'aria-label': 'Level elevation Y' },
  });
  const fromPortInput = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-input',
    value: 'out',
    dataset: { relationFromPort: 'true' },
    attributes: { 'aria-label': 'From port' },
  });
  const toPortInput = createElement(documentReference, 'input', {
    type: 'text',
    className: 'crucible-studio-input',
    value: 'in',
    dataset: { relationToPort: 'true' },
    attributes: { 'aria-label': 'To port' },
  });
  const offsetInput = createElement(documentReference, 'input', {
    type: 'number',
    className: 'crucible-studio-input',
    step: '0.05',
    value: '0',
    dataset: { relationOffset: 'true' },
    attributes: { 'aria-label': 'Relation offset' },
  });
  const targetLine = createPropertyLine(documentReference, createElement, 'Target', targetSelect);
  const sideLine = createPropertyLine(documentReference, createElement, 'Side', sideSelect);
  const axisLine = createPropertyLine(documentReference, createElement, 'Axis', axisSelect);
  const alignAtLine = createPropertyLine(documentReference, createElement, 'Align at', alignAtSelect);
  const centeredLine = createPropertyLine(documentReference, createElement, 'Axes', centeredSelect);
  const levelAtLine = createPropertyLine(documentReference, createElement, 'Face', levelAtSelect);
  const levelYLine = createPropertyLine(documentReference, createElement, 'Elevation', levelYInput);
  const fromPortLine = createPropertyLine(documentReference, createElement, 'From port', fromPortInput);
  const toPortLine = createPropertyLine(documentReference, createElement, 'To port', toPortInput);
  const offsetLine = createPropertyLine(documentReference, createElement, 'Offset', offsetInput);
  const addRelationButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-inline-button',
    textContent: 'Add relation',
    dataset: { relationAdd: 'true' },
  });

  relationsSection.body.append(
    relationList,
    createPropertyLine(documentReference, createElement, 'Kind', kindSelect),
    targetLine,
    sideLine,
    axisLine,
    alignAtLine,
    centeredLine,
    levelAtLine,
    levelYLine,
    fromPortLine,
    toPortLine,
    offsetLine,
    addRelationButton,
  );

  root.append(renderSection.group, relationsSection.group);
  container?.append(root);

  function setLineVisible(line, visible) {
    line.hidden = !visible;
    if (visible) line.removeAttribute('hidden');
    else line.setAttribute('hidden', '');
  }

  function syncRelationFormVisibility() {
    const kind = kindSelect.value;
    setLineVisible(targetLine, kind !== 'level');
    setLineVisible(sideLine, kind === 'attach' || kind === 'flush' || kind === 'gap');
    setLineVisible(axisLine, kind === 'align');
    setLineVisible(alignAtLine, kind === 'align');
    setLineVisible(centeredLine, kind === 'centered');
    setLineVisible(levelAtLine, kind === 'level');
    setLineVisible(levelYLine, kind === 'level');
    setLineVisible(fromPortLine, kind === 'connect');
    setLineVisible(toPortLine, kind === 'connect');
    setLineVisible(offsetLine, kind !== 'level');
  }

  kindSelect.addEventListener('change', syncRelationFormVisibility);
  syncRelationFormVisibility();

  function activeSelection() {
    const recipe = controller.scene.exportRecipe();
    const ids = selectedNodeIds();
    const activeId = controller.selectedNodeId ?? ids[0] ?? null;
    const nodes = ids.map(id => recipe.nodes.find(item => item.id === id)).filter(Boolean);
    const primary = recipe.nodes.find(item => item.id === activeId) ?? nodes[0] ?? null;
    return { recipe, nodes, primary };
  }

  function applyNodeFlags(patch) {
    const { nodes } = activeSelection();
    if (nodes.length === 0) return;
    try {
      const operations = nodes.map(node => ({ type: 'set-node', id: node.id, ...patch }));
      controller.applyImportOperations(operations, { detail: { kind: 'topology' } });
      sync();
    } catch (error) {
      announceError(error?.message || 'Could not update render flags.');
    }
  }

  // One undo step through the set-display operator, so an agent's checks and bytes apply to a person's change too.
  function applyDisplayFields(fields) {
    const { nodes } = activeSelection();
    if (nodes.length === 0) return;
    try {
      const operation = { type: 'operator', name: 'set-display', parts: nodes.map(node => node.id), ...fields };
      controller.applyImportOperations([operation], { detail: { kind: 'topology' } });
    } catch (error) {
      announceError(error?.message || 'Could not update display.');
    }
    sync();
  }

  displaySelect.addEventListener('change', () => applyDisplayFields({ display: displaySelect.value }));
  selectableSwitch.button.addEventListener('click', () => applyDisplayFields({ selectable: selectableSwitch.button.getAttribute('aria-checked') !== 'true' }));
  showInRendersSwitch.button.addEventListener('click', () => applyDisplayFields({ render: showInRendersSwitch.button.getAttribute('aria-checked') !== 'true' }));

  function syncSwitchFromNodes(line, nodes, read) {
    const values = new Set(nodes.map(read));
    const mixed = values.size > 1;
    line.button.dataset.mixed = String(mixed);
    line.button.setAttribute('aria-checked', mixed ? 'mixed' : String(values.has(true)));
  }

  function syncDisplayControls(nodes) {
    const none = nodes.length === 0;
    displaySelect.disabled = none;
    selectableSwitch.button.disabled = none;
    showInRendersSwitch.button.disabled = none;
    const modes = new Set(nodes.map(node => (['wire', 'bounds'].includes(node.properties?.display) ? node.properties.display : 'solid')));
    syncSelectMixedOption(displaySelect, documentReference, createElement, modes.size > 1);
    if (modes.size <= 1) displaySelect.value = [...modes][0] ?? 'solid';
    syncSwitchFromNodes(selectableSwitch, nodes, node => node.properties?.selectable !== false);
    syncSwitchFromNodes(showInRendersSwitch, nodes, node => node.properties?.render !== false);
  }

  const switchChecked = button => button.getAttribute('aria-checked') === 'true';
  const setSwitchChecked = (button, checked) => button.setAttribute('aria-checked', String(Boolean(checked)));

  holdoutSwitch.button.addEventListener('click', () => {
    const next = !switchChecked(holdoutSwitch.button);
    applyNodeFlags(next ? { holdout: true, shadowCatcher: false, shadowOnly: false } : { holdout: false });
  });
  shadowCatcherSwitch.button.addEventListener('click', () => {
    const next = !switchChecked(shadowCatcherSwitch.button);
    applyNodeFlags(next ? { shadowCatcher: true, holdout: false, shadowOnly: false } : { shadowCatcher: false });
  });
  shadowOnlySwitch.button.addEventListener('click', () => {
    const next = !switchChecked(shadowOnlySwitch.button);
    applyNodeFlags(next ? { shadowOnly: true, holdout: false, shadowCatcher: false, castShadow: true } : { shadowOnly: false });
  });
  decalSwitch.button.addEventListener('click', () => applyNodeFlags({ decal: !switchChecked(decalSwitch.button) }));
  depthLayerSelect.addEventListener('change', () => {
    applyNodeFlags({ depthLayer: Number(depthLayerSelect.value) });
  });

  async function applyBillboardState(enabled, screenHeight, alwaysOnTop) {
    const { recipe, primary } = activeSelection();
    if (!primary || !nodeHasGeometry(primary)) return;
    try {
      if (!enabled) {
        if (typeof controller.loadRecipe === 'function') {
          const nextRecipe = structuredClone(recipe);
          const nextNode = nextRecipe.nodes.find(node => node.id === primary.id);
          if (nextNode) delete nextNode.billboard;
          controller.loadRecipe(nextRecipe, { recordUndo: true, label: 'Disable billboard' });
        }
        sync();
        return;
      }
      const clampedHeight = Math.max(BILLBOARD_HEIGHT_MIN, Math.min(BILLBOARD_HEIGHT_MAX, Number(screenHeight) || 0.08));
      const nextBillboard = { screenHeight: clampedHeight };
      if (alwaysOnTop) nextBillboard.alwaysOnTop = true;
      const operations = [];
      if (alwaysOnTop && primary.material) {
        operations.push({ type: 'set-material', id: primary.material, depthTest: false, alphaMode: 'blend' });
      }
      operations.push({ type: 'set-node', id: primary.id, billboard: nextBillboard });
      await loadAgentSceneModules?.({ nodes: [{ ...primary, billboard: nextBillboard }] });
      controller.applyImportOperations(operations, { detail: { kind: 'topology' } });
      sync();
    } catch (error) {
      announceError(error?.message || 'Could not update billboard settings.');
      sync();
    }
  }

  billboardSwitch.button.addEventListener('click', () => {
    void applyBillboardState(!switchChecked(billboardSwitch.button), billboardHeightInput.value, switchChecked(billboardTopSwitch.button));
  });
  billboardHeightInput.addEventListener('change', () => {
    if (switchChecked(billboardSwitch.button)) {
      void applyBillboardState(true, billboardHeightInput.value, switchChecked(billboardTopSwitch.button));
    }
  });
  billboardTopSwitch.button.addEventListener('click', () => {
    if (switchChecked(billboardSwitch.button)) {
      void applyBillboardState(true, billboardHeightInput.value, !switchChecked(billboardTopSwitch.button));
    }
  });

  async function updateNodeRelations(node, nextRelations, notice) {
    try {
      await loadAgentSceneModules?.({ nodes: [{ ...node, relations: nextRelations }] });
      controller.applyImportOperations([{ type: 'set-node', id: node.id, relations: nextRelations }], { detail: { kind: 'topology' } });
      if (notice) announce(notice, undefined, 'success', { quiet: true });
      sync();
    } catch (error) {
      announceError(error?.message || 'Could not update relations.');
    }
  }

  addRelationButton.addEventListener('click', () => {
    const { primary } = activeSelection();
    if (!primary) return;
    const existing = Array.isArray(primary.relations) ? primary.relations : [];
    if (existing.length >= MAXIMUM_RELATIONS_PER_NODE) {
      announceError(`Each node supports at most ${MAXIMUM_RELATIONS_PER_NODE} relations.`);
      return;
    }
    const kind = kindSelect.value;
    const targetId = targetSelect.value;
    if (kind !== 'level' && !targetId) {
      announceError('Add another object first so this relation has a target.');
      return;
    }
    const offset = Number(offsetInput.value) || 0;
    let relation;
    if (kind === 'level') {
      relation = { kind: 'level', at: levelAtSelect.value, y: Number(levelYInput.value) || 0 };
    } else if (kind === 'align') {
      relation = { kind: 'align', to: targetId, axis: axisSelect.value, at: alignAtSelect.value, ...(offset !== 0 ? { offset } : {}) };
    } else if (kind === 'centered') {
      relation = { kind: 'centered', to: targetId, axes: centeredSelect.value.split(''), ...(offset !== 0 ? { offset } : {}) };
    } else if (kind === 'connect') {
      relation = {
        kind: 'connect',
        to: targetId,
        fromPort: String(fromPortInput.value || 'out').trim() || 'out',
        toPort: String(toPortInput.value || 'in').trim() || 'in',
        ...(offset !== 0 ? { offset } : {}),
      };
    } else {
      relation = { kind, to: targetId, side: sideSelect.value, ...(offset !== 0 ? { offset } : {}) };
    }
    void updateNodeRelations(primary, [...existing, relation], 'Added relation');
  });

  function sync() {
    const { recipe, nodes, primary } = activeSelection();
    syncDisplayControls(nodes);
    const hasMesh = nodes.some(node => nodeHasGeometry(node));
    const hasMeshOrAsset = nodes.some(node => nodeHasGeometry(node) || node.asset !== undefined);
    holdoutSwitch.button.disabled = !hasMeshOrAsset;
    shadowCatcherSwitch.button.disabled = !hasMeshOrAsset;
    shadowOnlySwitch.button.disabled = !hasMeshOrAsset;
    decalSwitch.button.disabled = !hasMesh;
    depthLayerSelect.disabled = !hasMesh;

    setSwitchChecked(holdoutSwitch.button, primary?.holdout === true);
    setSwitchChecked(shadowCatcherSwitch.button, primary?.shadowCatcher === true);
    setSwitchChecked(shadowOnlySwitch.button, primary?.shadowOnly === true);
    setSwitchChecked(decalSwitch.button, primary?.decal === true);
    depthLayerSelect.value = String(primary?.depthLayer ?? 0);

    const geometry = nodeGeometrySpec(recipe, primary);
    const isPlaneBillboardEligible = Boolean(geometry && (geometry.type === 'plane' || geometry.type === 'grid'));
    setLineVisible(billboardSwitch.line, isPlaneBillboardEligible);
    const billboardActive = Boolean(primary?.billboard);
    setSwitchChecked(billboardSwitch.button, billboardActive);
    billboardFields.hidden = !(isPlaneBillboardEligible && billboardActive);
    if (isPlaneBillboardEligible && billboardActive) billboardFields.removeAttribute('hidden');
    else billboardFields.setAttribute('hidden', '');
    if (primary?.billboard?.screenHeight !== undefined) {
      billboardHeightInput.value = String(primary.billboard.screenHeight);
    }
    setSwitchChecked(billboardTopSwitch.button, primary?.billboard?.alwaysOnTop === true);

    const otherNodes = recipe.nodes.filter(item => item.id !== primary?.id && !item.assetPart);
    const previousTarget = targetSelect.value;
    targetSelect.replaceChildren(
      ...(otherNodes.length > 0
        ? otherNodes.map(item => createElement(documentReference, 'option', { value: item.id, textContent: item.label || item.id }))
        : [createElement(documentReference, 'option', { value: '', textContent: 'No other objects' })]),
    );
    targetSelect.value = otherNodes.some(item => item.id === previousTarget) ? previousTarget : (otherNodes[0]?.id ?? '');
    addRelationButton.disabled = !primary;

    const relations = Array.isArray(primary?.relations) ? primary.relations : [];
    relationsSection.titleSpan.textContent = relations.length > 0 ? `Relations (${relations.length})` : 'Relations';
    relationList.replaceChildren();
    if (relations.length === 0) {
      relationList.append(createElement(documentReference, 'div', { className: 'crucible-studio-empty-note', textContent: 'No relations on this object.' }));
    } else {
      relations.forEach((relation, index) => {
        const removeButton = createElement(
          documentReference,
          'button',
          {
            type: 'button',
            className: 'crucible-studio-inline-button',
            textContent: 'Remove',
            dataset: { relationRemove: String(index) },
          },
        );
        removeButton.addEventListener('click', () => {
          const next = relations.filter((_, itemIndex) => itemIndex !== index);
          void updateNodeRelations(primary, next, 'Removed relation');
        });
        relationList.append(
          createElement(
            documentReference,
            'div',
            { className: 'crucible-studio-relation-row' },
            createElement(documentReference, 'span', { textContent: summarizeRelation(relation) }),
            removeButton,
          ),
        );
      });
    }
  }

  return Object.freeze({ element: root, sync, renderSection, relationsSection });
}
