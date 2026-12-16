// Edit Mode side toolbox panel mounted inside the Object tab of the Properties column when mesh edit mode is active.
// Exposes Inset region/individual options, the Vertex Groups panel (list, create, assign, remove, select, deselect,
// rename, delete, lock), and Custom Normals tools (set from faces, average, weighted, point at, smooth, copy/paste, reset).
import { createMeshEditor } from './studio-mesh-edit.js';
import { createProportionalPopover, createProportionalSettings } from './studio-proportional.js';
import { createFaceToolInput, DEFAULT_INSET_OPTIONS } from './studio-mesh-tool.js';
import { createPropertyLine, createSwitchLine } from './studio-property-panel.js';

const PANEL_CSS = `
.crucible-studio-edit-panel[hidden] {
  display: none;
}
.crucible-studio-edit-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--studio-space-8);
}
.crucible-studio-edit-panel .crucible-studio-property-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--studio-space-4);
}
.crucible-studio-edit-panel .crucible-studio-property-rows {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--studio-space-4);
}
.crucible-studio-edit-panel .crucible-studio-property-rows[hidden] {
  display: none;
}
.crucible-studio-edit-panel .crucible-studio-prop > input[type="number"],
.crucible-studio-edit-panel .crucible-studio-prop > select {
  min-inline-size: 0;
  inline-size: 100%;
}
.crucible-studio .crucible-studio-edit-panel .crucible-studio-prop > select {
  text-align: start;
  text-align-last: start;
  padding-inline: var(--studio-space-8) var(--studio-space-24);
}
.crucible-studio-edit-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--studio-space-4);
}
.crucible-studio-edit-field-label {
  color: var(--studio-muted);
  font-size: 11.5px;
}
.crucible-studio-edit-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--studio-space-4);
}
.crucible-studio .crucible-studio-edit-panel button.crucible-studio-edit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-inline-size: 0;
  inline-size: 100%;
  min-block-size: 26px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--studio-text) 7%, transparent);
  color: var(--studio-text);
  font: inherit;
  font-size: 11.5px;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.crucible-studio .crucible-studio-edit-panel button.crucible-studio-edit-btn:hover:not(:disabled),
.crucible-studio .crucible-studio-edit-panel button.crucible-studio-edit-btn:focus-visible:not(:disabled) {
  background: color-mix(in srgb, var(--studio-text) 13%, transparent);
}
.crucible-studio .crucible-studio-edit-panel button.crucible-studio-edit-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.crucible-studio-vgroup-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: var(--studio-space-4);
  padding: var(--studio-space-4);
  max-block-size: 132px;
  overflow-y: auto;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--studio-text) 3%, transparent);
}
.crucible-studio-vgroup-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 24px 24px;
  align-items: center;
  gap: 2px;
}
.crucible-studio .crucible-studio-vgroup-row button.crucible-studio-vgroup-select {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--studio-space-4);
  min-inline-size: 0;
  inline-size: 100%;
  min-block-size: 24px;
  padding: 0 var(--studio-space-8);
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-text);
  font: inherit;
  font-size: 12px;
  text-align: start;
  cursor: pointer;
}
.crucible-studio .crucible-studio-vgroup-row button.crucible-studio-vgroup-select[aria-pressed="true"] {
  background: color-mix(in srgb, var(--studio-accent) 16%, transparent);
  border-color: color-mix(in srgb, var(--studio-accent) 45%, transparent);
}
.crucible-studio-vgroup-name {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.crucible-studio-vgroup-count {
  flex: 0 0 auto;
  color: var(--studio-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.crucible-studio .crucible-studio-vgroup-row button.crucible-studio-vgroup-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  inline-size: 24px;
  min-inline-size: 24px;
  block-size: 24px;
  min-block-size: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-muted);
  cursor: pointer;
}
.crucible-studio .crucible-studio-vgroup-row button.crucible-studio-vgroup-icon .crucible-studio-icon {
  inline-size: 13px;
  block-size: 13px;
}
.crucible-studio .crucible-studio-vgroup-row button.crucible-studio-vgroup-icon[aria-pressed="true"] {
  color: var(--studio-accent);
  border-color: color-mix(in srgb, var(--studio-accent) 45%, transparent);
  background: color-mix(in srgb, var(--studio-accent) 12%, transparent);
}
.crucible-studio .crucible-studio-vgroup-row button.crucible-studio-vgroup-icon:hover:not(:disabled) {
  background: color-mix(in srgb, var(--studio-text) 10%, transparent);
  color: var(--studio-text);
}
.crucible-studio .crucible-studio-vgroup-row button.crucible-studio-vgroup-icon:disabled {
  opacity: 0.35;
  cursor: default;
}
.crucible-studio-vgroup-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 28px auto;
  align-items: center;
  gap: var(--studio-space-4);
}
.crucible-studio-vgroup-form input[type="text"] {
  min-inline-size: 0;
  inline-size: 100%;
  min-block-size: 26px;
  padding: var(--studio-space-4) var(--studio-space-8);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-surface);
  color: var(--studio-text);
  font: inherit;
  font-size: 12px;
}
.crucible-studio-edit-note {
  color: var(--studio-muted);
  font-size: 11.5px;
  line-height: 1.3;
  padding: var(--studio-space-4);
}
.crucible-studio-edit-xyz {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--studio-space-4);
}
.crucible-studio-edit-xyz input[type="number"] {
  min-inline-size: 0;
  inline-size: 100%;
  min-block-size: 26px;
  padding: var(--studio-space-4);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-surface);
  color: var(--studio-text);
  font: inherit;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
`;

function ensureStyles(documentReference) {
  const host = documentReference.head ?? documentReference.documentElement;
  if (documentReference.querySelector?.('style[data-mesh-edit-panel]') || [...(host?.children ?? [])].some(child => child.dataset?.meshEditPanel === 'true')) return;
  const style = documentReference.createElement('style');
  style.dataset.meshEditPanel = 'true';
  style.textContent = PANEL_CSS;
  host?.append(style);
}

function buildElement(documentReference, tag, properties = {}, ...children) {
  const element = documentReference.createElement(tag);
  if (properties.className) element.className = properties.className;
  if (properties.type) element.type = properties.type;
  if (properties.value !== undefined) element.value = properties.value;
  if (properties.placeholder !== undefined) element.placeholder = properties.placeholder;
  if (properties.min !== undefined) element.min = properties.min;
  if (properties.max !== undefined) element.max = properties.max;
  if (properties.step !== undefined) element.step = properties.step;
  if (properties.title) element.title = properties.title;
  if (properties.textContent !== undefined) element.textContent = properties.textContent;
  if (properties.hidden !== undefined) element.hidden = Boolean(properties.hidden);
  if (properties.dataset) {
    for (const [key, value] of Object.entries(properties.dataset)) element.dataset[key] = value;
  }
  if (properties.attributes) {
    for (const [key, value] of Object.entries(properties.attributes)) element.setAttribute(key, value);
  }
  element.append(...children);
  return element;
}

function createFoldMemory() {
  const open = new Map();
  return { isOpen: (id, openByDefault) => open.get(id) ?? openByDefault, setOpen: (id, value) => open.set(id, value) };
}

function createCollapsibleEditSection({ documentReference, createIcon, groups, id, title, iconName, defaultOpen = true, rows }) {
  const rowsContainer = buildElement(documentReference, 'div', { className: 'crucible-studio-property-rows' }, ...rows);
  const label = buildElement(documentReference, 'span', { textContent: title });
  const marks = [];
  if (createIcon) {
    const chevron = createIcon(documentReference, 'chevron');
    chevron.setAttribute('class', 'crucible-studio-icon crucible-studio-chevron');
    const icon = createIcon(documentReference, iconName);
    icon.setAttribute('class', 'crucible-studio-icon crucible-studio-section-icon');
    marks.push(chevron, icon);
  }
  const heading = buildElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-property-title',
    dataset: { editSectionToggle: id },
  }, ...marks, label);
  const container = buildElement(documentReference, 'div', {
    className: 'crucible-studio-property-section',
    dataset: { section: `edit-${id}` },
  }, heading, rowsContainer);
  const setOpen = open => {
    container.dataset.open = open ? 'true' : 'false';
    heading.setAttribute('aria-expanded', open ? 'true' : 'false');
    rowsContainer.hidden = !open;
  };
  setOpen(groups.isOpen(`edit.${id}`, defaultOpen));
  heading.addEventListener('click', () => {
    const next = container.dataset.open !== 'true';
    groups.setOpen(`edit.${id}`, next);
    setOpen(next);
  });
  return { container, setOpen };
}

function makeButton(documentReference, label, dataset, title = label) {
  return buildElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-edit-btn',
    textContent: label,
    title,
    dataset,
  });
}

function makeSelect(documentReference, ariaLabel, dataset, options) {
  return buildElement(
    documentReference,
    'select',
    { dataset, attributes: { 'aria-label': ariaLabel } },
    ...options.map(([value, label]) => buildElement(documentReference, 'option', { value, textContent: label })),
  );
}

function makeNumberInput(documentReference, ariaLabel, dataset, { value, min, max, step }) {
  return buildElement(documentReference, 'input', {
    type: 'number',
    value: String(value),
    ...(min !== undefined ? { min: String(min) } : {}),
    ...(max !== undefined ? { max: String(max) } : {}),
    ...(step !== undefined ? { step: String(step) } : {}),
    dataset,
    attributes: { 'aria-label': ariaLabel },
  });
}

function createInsetSection({ documentReference, createIcon, groups, editor, startFaceTool, onApplied }) {
  const modeSelect = makeSelect(documentReference, 'Inset mode', { insetMode: 'true' }, [
    ['region', 'Region'],
    ['individual', 'Individual'],
  ]);
  const thicknessInput = makeNumberInput(documentReference, 'Inset thickness', { insetThickness: 'true' }, { value: 0.05, min: 0.001, max: 100, step: 0.01 });
  const depthInput = makeNumberInput(documentReference, 'Inset depth', { insetDepth: 'true' }, { value: DEFAULT_INSET_OPTIONS.depth, min: -100, max: 100, step: 0.01 });
  const boundarySwitch = createSwitchLine(documentReference, buildElement, 'Boundary');
  const outsetSwitch = createSwitchLine(documentReference, buildElement, 'Outset');
  const relativeSwitch = createSwitchLine(documentReference, buildElement, 'Relative');
  const evenSwitch = createSwitchLine(documentReference, buildElement, 'Even');
  const edgeRailSwitch = createSwitchLine(documentReference, buildElement, 'Edge rail');
  boundarySwitch.button.dataset.insetFlag = 'boundary';
  outsetSwitch.button.dataset.insetFlag = 'outset';
  relativeSwitch.button.dataset.insetFlag = 'relative';
  evenSwitch.button.dataset.insetFlag = 'even';
  edgeRailSwitch.button.dataset.insetFlag = 'edgeRail';

  const applyButton = makeButton(documentReference, 'Inset faces', { insetApply: 'true' }, 'Apply inset to selected faces');
  const dragButton = makeButton(documentReference, 'Drag (I)', { insetInteractive: 'true' }, 'Interactive inset (I)');
  const actionGrid = buildElement(documentReference, 'div', { className: 'crucible-studio-edit-actions' }, applyButton, dragButton);

  modeSelect.addEventListener('change', () => {
    editor.setInsetOptions({ mode: modeSelect.value });
    onApplied();
  });
  depthInput.addEventListener('change', () => {
    const parsed = Number(depthInput.value);
    if (Number.isFinite(parsed)) editor.setInsetOptions({ depth: parsed });
    onApplied();
  });
  for (const [flag, control] of [
    ['boundary', boundarySwitch],
    ['outset', outsetSwitch],
    ['relative', relativeSwitch],
    ['even', evenSwitch],
    ['edgeRail', edgeRailSwitch],
  ]) {
    control.button.addEventListener('click', () => {
      editor.toggleInsetOption(flag);
      onApplied();
    });
  }
  applyButton.addEventListener('click', () => {
    const thickness = Number(thicknessInput.value);
    const depth = Number(depthInput.value);
    editor.applyInset({
      mode: modeSelect.value,
      thickness: Number.isFinite(thickness) && thickness > 0 ? thickness : 0.05,
      depth: Number.isFinite(depth) ? depth : 0,
    });
    onApplied();
  });
  dragButton.addEventListener('click', () => {
    const mode = modeSelect.value;
    startFaceTool?.(mode === 'individual' ? 'insetIndividual' : 'inset');
    onApplied();
  });

  const section = createCollapsibleEditSection({
    documentReference,
    createIcon,
    groups,
    id: 'inset',
    title: 'Inset',
    iconName: 'meshFace',
    defaultOpen: true,
    rows: [
      createPropertyLine(documentReference, buildElement, 'Mode', modeSelect),
      createPropertyLine(documentReference, buildElement, 'Thickness', thicknessInput),
      createPropertyLine(documentReference, buildElement, 'Depth', depthInput),
      boundarySwitch.line,
      outsetSwitch.line,
      relativeSwitch.line,
      evenSwitch.line,
      edgeRailSwitch.line,
      actionGrid,
    ],
  });

  function sync() {
    const options = editor.getInsetOptions();
    modeSelect.value = options.mode;
    depthInput.value = String(options.depth);
    boundarySwitch.button.setAttribute('aria-checked', String(options.boundary));
    outsetSwitch.button.setAttribute('aria-checked', String(options.outset));
    relativeSwitch.button.setAttribute('aria-checked', String(options.relative));
    evenSwitch.button.setAttribute('aria-checked', String(options.even));
    edgeRailSwitch.button.setAttribute('aria-checked', String(options.edgeRail));
  }

  return { container: section.container, sync };
}

function createVertexGroupsSection({ documentReference, createIcon, groups, editor, onApplied }) {
  let activeGroup = null;
  const listElement = buildElement(documentReference, 'div', {
    className: 'crucible-studio-vgroup-list',
    dataset: { vertexGroupList: 'true' },
    attributes: { role: 'list', 'aria-label': 'Vertex groups' },
  });
  const nameInput = buildElement(documentReference, 'input', {
    type: 'text',
    placeholder: 'Group name',
    dataset: { vertexGroupName: 'true' },
    attributes: { 'aria-label': 'Vertex group name' },
  });
  const createButton = makeButton(documentReference, '+', { vertexGroupCreate: 'true' }, 'Create vertex group');
  const renameButton = makeButton(documentReference, 'Rename', { vertexGroupRename: 'true' }, 'Rename active vertex group');
  const formRow = buildElement(documentReference, 'div', { className: 'crucible-studio-vgroup-form' }, nameInput, createButton, renameButton);

  const weightInput = makeNumberInput(documentReference, 'Vertex group weight', { vertexGroupWeight: 'true' }, { value: 1, min: 0, max: 1, step: 0.05 });
  const assignButton = makeButton(documentReference, 'Assign', { vertexGroupAssign: 'true' }, 'Assign selected vertices to active group');
  const removeButton = makeButton(documentReference, 'Remove', { vertexGroupRemove: 'true' }, 'Remove selected vertices from active group');
  const selectButton = makeButton(documentReference, 'Select', { vertexGroupSelect: 'true' }, 'Select elements in active group');
  const deselectButton = makeButton(documentReference, 'Deselect', { vertexGroupDeselect: 'true' }, 'Deselect elements in active group');
  const actionsGrid = buildElement(documentReference, 'div', { className: 'crucible-studio-edit-actions' }, assignButton, removeButton, selectButton, deselectButton);

  function nextDefaultName(existingNames) {
    for (let suffix = 1; suffix <= 99; suffix += 1) {
      const candidate = `group_${suffix}`;
      if (!existingNames.includes(candidate)) return candidate;
    }
    return 'group';
  }

  createButton.addEventListener('click', () => {
    const existing = editor.vertexGroups().map(item => item.name);
    const chosen = nameInput.value.trim() || nextDefaultName(existing);
    const outcome = editor.createVertexGroup(chosen);
    if (outcome?.ok) {
      activeGroup = chosen;
      nameInput.value = '';
    }
    onApplied();
  });
  renameButton.addEventListener('click', () => {
    if (!activeGroup) return;
    const nextName = nameInput.value.trim();
    const outcome = editor.renameVertexGroup(activeGroup, nextName);
    if (outcome?.ok) {
      activeGroup = nextName;
      nameInput.value = '';
    }
    onApplied();
  });
  assignButton.addEventListener('click', () => {
    if (!activeGroup) return;
    const weight = Number(weightInput.value);
    editor.assignVertexGroup(activeGroup, Number.isFinite(weight) ? Math.max(0, Math.min(1, weight)) : 1);
    onApplied();
  });
  removeButton.addEventListener('click', () => {
    if (!activeGroup) return;
    editor.removeVertexGroup(activeGroup);
    onApplied();
  });
  selectButton.addEventListener('click', () => {
    if (!activeGroup) return;
    editor.selectVertexGroup(activeGroup);
    onApplied();
  });
  deselectButton.addEventListener('click', () => {
    if (!activeGroup) return;
    editor.deselectVertexGroup(activeGroup);
    onApplied();
  });

  const section = createCollapsibleEditSection({
    documentReference,
    createIcon,
    groups,
    id: 'vertex-groups',
    title: 'Vertex groups',
    iconName: 'group',
    defaultOpen: true,
    rows: [
      listElement,
      formRow,
      createPropertyLine(documentReference, buildElement, 'Weight', weightInput),
      actionsGrid,
    ],
  });

  let lastListSignature = '';

  function sync() {
    const entries = editor.vertexGroups();
    if (!entries.some(entry => entry.name === activeGroup)) {
      activeGroup = entries[0]?.name ?? null;
    }
    const activeEntry = entries.find(entry => entry.name === activeGroup) ?? null;
    const locked = Boolean(activeEntry?.locked);
    const hasSelection = (editor.selection?.indices.length ?? 0) > 0;
    renameButton.disabled = !activeEntry || locked;
    assignButton.disabled = !activeEntry || locked || !hasSelection;
    removeButton.disabled = !activeEntry || locked || !hasSelection;
    selectButton.disabled = !activeEntry;
    deselectButton.disabled = !activeEntry || !hasSelection;

    const signature = `${activeGroup ?? ''}|${entries.map(entry => `${entry.name}:${entry.count}:${entry.locked ? 1 : 0}`).join('|')}`;
    if (signature === lastListSignature) return;
    lastListSignature = signature;
    listElement.replaceChildren();
    if (entries.length === 0) {
      listElement.append(buildElement(documentReference, 'div', {
        className: 'crucible-studio-edit-note',
        textContent: 'No vertex groups yet.',
      }));
      return;
    }
    for (const entry of entries) {
      const isSelected = entry.name === activeGroup;
      const selectRowButton = buildElement(
        documentReference,
        'button',
        {
          type: 'button',
          className: 'crucible-studio-vgroup-select',
          title: `${entry.name} (${entry.count} weighted)`,
          dataset: { vertexGroupItem: entry.name },
          attributes: { 'aria-pressed': isSelected ? 'true' : 'false' },
        },
        buildElement(documentReference, 'span', { className: 'crucible-studio-vgroup-name', textContent: entry.name }),
        buildElement(documentReference, 'span', { className: 'crucible-studio-vgroup-count', textContent: String(entry.count) }),
      );
      selectRowButton.addEventListener('click', () => {
        activeGroup = entry.name;
        lastListSignature = '';
        sync();
      });

      const lockButton = buildElement(
        documentReference,
        'button',
        {
          type: 'button',
          className: 'crucible-studio-vgroup-icon',
          title: entry.locked ? `Unlock ${entry.name}` : `Lock ${entry.name}`,
          dataset: { vertexGroupLock: entry.name },
          attributes: { 'aria-label': entry.locked ? `Unlock ${entry.name}` : `Lock ${entry.name}`, 'aria-pressed': entry.locked ? 'true' : 'false' },
        },
        ...(createIcon ? [createIcon(documentReference, 'lock')] : [documentReference.createTextNode('L')]),
      );
      lockButton.addEventListener('click', () => {
        editor.toggleVertexGroupLock(entry.name);
        lastListSignature = '';
        onApplied();
      });

      const deleteButton = buildElement(
        documentReference,
        'button',
        {
          type: 'button',
          className: 'crucible-studio-vgroup-icon',
          title: `Delete ${entry.name}`,
          dataset: { vertexGroupDelete: entry.name },
          attributes: { 'aria-label': `Delete ${entry.name}` },
        },
        ...(createIcon ? [createIcon(documentReference, 'remove')] : [documentReference.createTextNode('X')]),
      );
      deleteButton.disabled = entry.locked;
      deleteButton.addEventListener('click', () => {
        editor.deleteVertexGroup(entry.name);
        lastListSignature = '';
        onApplied();
      });

      const row = buildElement(documentReference, 'div', {
        className: 'crucible-studio-vgroup-row',
        attributes: { role: 'listitem' },
      }, selectRowButton, lockButton, deleteButton);
      listElement.append(row);
    }
  }

  return { container: section.container, sync };
}

function createCustomNormalsSection({ documentReference, createIcon, groups, editor, onApplied }) {
  const statusNote = buildElement(documentReference, 'div', {
    className: 'crucible-studio-edit-note',
    dataset: { customNormalsStatus: 'true' },
    textContent: 'Automatic normals',
  });
  const averageWeightSelect = makeSelect(documentReference, 'Average normal weight', { customNormalAverageWeight: 'true' }, [
    ['angle', 'Angle'],
    ['area', 'Area'],
    ['plain', 'Plain'],
  ]);
  const weightedAmountInput = makeNumberInput(documentReference, 'Weighted normal weight', { customNormalWeightedAmount: 'true' }, { value: 50, min: 1, max: 100, step: 5 });
  const weightedAngleInput = makeNumberInput(documentReference, 'Weighted normal angle', { customNormalWeightedAngle: 'true' }, { value: 30, min: 0, max: 180, step: 5 });

  const targetXInput = makeNumberInput(documentReference, 'Target X', { customNormalTargetAxis: 'x' }, { value: 0, step: 0.1 });
  const targetYInput = makeNumberInput(documentReference, 'Target Y', { customNormalTargetAxis: 'y' }, { value: 1, step: 0.1 });
  const targetZInput = makeNumberInput(documentReference, 'Target Z', { customNormalTargetAxis: 'z' }, { value: 0, step: 0.1 });
  const targetGrid = buildElement(documentReference, 'div', { className: 'crucible-studio-edit-xyz' }, targetXInput, targetYInput, targetZInput);
  const targetField = buildElement(
    documentReference,
    'div',
    { className: 'crucible-studio-edit-field' },
    buildElement(documentReference, 'span', { className: 'crucible-studio-edit-field-label', textContent: 'Target (X, Y, Z)' }),
    targetGrid,
  );
  const awaySwitch = createSwitchLine(documentReference, buildElement, 'Point away');
  awaySwitch.button.dataset.customNormalAway = 'true';

  const smoothFactorInput = makeNumberInput(documentReference, 'Normal smooth factor', { customNormalSmoothFactor: 'true' }, { value: 0.5, min: 0, max: 1, step: 0.1 });
  const smoothPassesInput = makeNumberInput(documentReference, 'Normal smooth passes', { customNormalSmoothPasses: 'true' }, { value: 1, min: 1, max: 64, step: 1 });

  const fromFacesButton = makeButton(documentReference, 'From faces', { customNormalAction: 'set_from_faces' }, 'Set custom normals from face normals');
  const averageButton = makeButton(documentReference, 'Average', { customNormalAction: 'average' }, 'Average custom normals on selection');
  const pointButton = makeButton(documentReference, 'Point at', { customNormalAction: 'point_at' }, 'Point custom normals toward or away from target');
  const weightedButton = makeButton(documentReference, 'Weighted', { customNormalAction: 'weighted' }, 'Apply area-weighted normals');
  const smoothButton = makeButton(documentReference, 'Smooth', { customNormalAction: 'smooth' }, 'Smooth custom normals across neighbours');
  const resetButton = makeButton(documentReference, 'Reset', { customNormalAction: 'reset' }, 'Reset custom normals to automatic');
  const copyButton = makeButton(documentReference, 'Copy', { customNormalCopy: 'true' }, 'Copy normal from first selected vertex');
  const pasteButton = makeButton(documentReference, 'Paste', { customNormalAction: 'paste' }, 'Paste copied normal or target vector');
  const actionGrid = buildElement(
    documentReference,
    'div',
    { className: 'crucible-studio-edit-actions' },
    fromFacesButton,
    averageButton,
    pointButton,
    weightedButton,
    smoothButton,
    resetButton,
    copyButton,
    pasteButton,
  );

  awaySwitch.button.addEventListener('click', () => {
    const next = awaySwitch.button.getAttribute('aria-checked') !== 'true';
    awaySwitch.button.setAttribute('aria-checked', String(next));
  });
  fromFacesButton.addEventListener('click', () => {
    editor.applyCustomNormal({ action: 'set_from_faces' });
    onApplied();
  });
  averageButton.addEventListener('click', () => {
    editor.applyCustomNormal({ action: 'average', weight: averageWeightSelect.value });
    onApplied();
  });
  pointButton.addEventListener('click', () => {
    const target = [Number(targetXInput.value) || 0, Number(targetYInput.value) || 0, Number(targetZInput.value) || 0];
    const away = awaySwitch.button.getAttribute('aria-checked') === 'true';
    editor.applyCustomNormal({ action: 'point_at', target, away });
    onApplied();
  });
  weightedButton.addEventListener('click', () => {
    const weight = Number(weightedAmountInput.value);
    const angle = Number(weightedAngleInput.value);
    editor.applyCustomNormal({
      action: 'weighted',
      weight: Number.isFinite(weight) ? Math.max(1, Math.min(100, weight)) : 50,
      angle: Number.isFinite(angle) ? Math.max(0, Math.min(180, angle)) : 30,
    });
    onApplied();
  });
  smoothButton.addEventListener('click', () => {
    const factor = Number(smoothFactorInput.value);
    const iterations = Math.round(Number(smoothPassesInput.value));
    editor.applyCustomNormal({
      action: 'smooth',
      factor: Number.isFinite(factor) ? Math.max(0, Math.min(1, factor)) : 0.5,
      iterations: Number.isInteger(iterations) ? Math.max(1, Math.min(64, iterations)) : 1,
    });
    onApplied();
  });
  copyButton.addEventListener('click', () => {
    editor.copySelectedNormal();
    onApplied();
  });
  pasteButton.addEventListener('click', () => {
    const state = editor.customNormalState();
    const fallbackDirection = [Number(targetXInput.value) || 0, Number(targetYInput.value) || 0, Number(targetZInput.value) || 0];
    editor.applyCustomNormal({ action: 'paste', direction: state.copiedNormal ?? fallbackDirection });
    onApplied();
  });
  resetButton.addEventListener('click', () => {
    editor.applyCustomNormal({ action: 'reset' });
    onApplied();
  });

  const section = createCollapsibleEditSection({
    documentReference,
    createIcon,
    groups,
    id: 'custom-normals',
    title: 'Custom normals',
    iconName: 'modifierSmoothByAngle',
    defaultOpen: true,
    rows: [
      statusNote,
      createPropertyLine(documentReference, buildElement, 'Average by', averageWeightSelect),
      createPropertyLine(documentReference, buildElement, 'Weight', weightedAmountInput),
      createPropertyLine(documentReference, buildElement, 'Angle', weightedAngleInput),
      targetField,
      awaySwitch.line,
      createPropertyLine(documentReference, buildElement, 'Smooth', smoothFactorInput),
      createPropertyLine(documentReference, buildElement, 'Passes', smoothPassesInput),
      actionGrid,
    ],
  });

  function sync() {
    const status = editor.customNormalState();
    const copiedSuffix = status.copiedNormal ? ` (copied)` : '';
    statusNote.textContent = status.hasCustomNormals ? `Custom normals active${copiedSuffix}` : `Automatic normals${copiedSuffix}`;
    copyButton.disabled = status.selectedCount === 0;
  }

  return { container: section.container, sync };
}

/**
 * Mounts the Edit Mode side toolbox (Inset, Vertex groups, Custom normals) into `panelHost` (the Object tab body).
 * Hidden outside Edit mode; remembers section fold states via `groups`.
 */
export function createMeshEditPanel({
  documentReference,
  editor,
  panelHost = null,
  groups = createFoldMemory(),
  createIcon = null,
  startFaceTool = null,
  onUpdate = () => {},
}) {
  ensureStyles(documentReference);
  const element = buildElement(documentReference, 'div', {
    className: 'crucible-studio-properties crucible-studio-edit-panel',
    hidden: true,
    dataset: { meshEditPanel: 'true' },
    attributes: { role: 'group', 'aria-label': 'Mesh edit tools' },
  });
  const onApplied = () => {
    sync();
    onUpdate();
  };
  const insetSection = createInsetSection({ documentReference, createIcon, groups, editor, startFaceTool, onApplied });
  const vertexGroupsSection = createVertexGroupsSection({ documentReference, createIcon, groups, editor, onApplied });
  const customNormalsSection = createCustomNormalsSection({ documentReference, createIcon, groups, editor, onApplied });
  element.append(insetSection.container, vertexGroupsSection.container, customNormalsSection.container);
  panelHost?.prepend(element);

  function sync() {
    const active = Boolean(editor?.active);
    element.hidden = !active;
    if (!active) return;
    insetSection.sync();
    vertexGroupsSection.sync();
    customNormalsSection.sync();
  }

  function dispose() {
    element.remove();
  }

  return Object.freeze({ element, sync, dispose });
}

/**
 * Initializes the lazy Edit Mode bundle (mesh editor, proportional popover, face-tool input and side toolbox panel)
 * in one call from studio.js so entry:studio carries none of it.
 */
export function createMeshEditSession({
  documentReference,
  root,
  controller,
  announce,
  getRenderer,
  localCoordinates,
  bindPopoverAnchor,
  viewportBars,
  proportionalMenuButton,
  proportionalPopoverId,
  seeThroughEnabled,
  panelHost,
  groups,
  createIcon,
  startFaceTool,
  onSyncUi,
  onRequestFrame,
  onSelectionChange,
}) {
  let proportionalPopover = null;
  let editor = null;
  const proportional = createProportionalSettings({
    onChange: () => {
      proportionalPopover?.sync();
      editor?.reweighDrag();
      onSyncUi();
      onRequestFrame();
    },
  });
  proportionalPopover = createProportionalPopover({ documentReference, settings: proportional, popoverId: proportionalPopoverId });
  root.append(proportionalPopover.popover);
  bindPopoverAnchor(() => viewportBars.proportionalAnchor, proportionalPopover.popover, {
    beside: () => viewportBars.proportionalAnchor === proportionalMenuButton,
  });
  editor = createMeshEditor({ controller, announce, getRenderer, proportional });
  editor.setSeeThrough(seeThroughEnabled());
  const faceToolInput = createFaceToolInput({ documentReference, editor, localCoordinates, onChange: onSelectionChange });
  const editPanel = createMeshEditPanel({
    documentReference,
    editor,
    panelHost,
    groups,
    createIcon,
    startFaceTool,
    onUpdate: onSelectionChange,
  });
  return { editor, faceToolInput, editPanel };
}
