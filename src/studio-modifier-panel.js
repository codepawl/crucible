import { createPropertyLine } from './studio-property-panel.js';
import { CONVERTIBLE_PRIMITIVES, nodeGeometrySpec, planOwnMesh } from './studio-own-mesh.js';
import { hasStudioTab, registerStudioTab } from './studio-registry.js';
import { everyPropertyWorkspace } from './studio-property-tabs.js';
import { fillCascadeMenu, wireMenuKeyboard } from './studio-cascade-menu.js';
import { loadMeshBooleans, meshBooleansLoaded } from './agent-scene-modules.js';
import { solidifyComplexLoaded } from './solidify-complex-hooks.js';
import './studio-modeling-extras.js';
import {
  MODIFIERS,
  MODIFIER_LIMITS,
  MODIFIER_NAMES,
  MODIFIER_CHOICE_GROUPS,
  MODIFIER_TARGET_PRIMITIVES,
  modifierIdOf,
  modifierFieldValue,
  withModifierField,
} from './studio-modifier-catalog.js';

// The stack tab of the Properties editor: the modifiers as collapsible blocks, each with a header (name, show in
// viewport, apply, delete, move) and its fields, and the Add Modifier menu under them, grouped by kind (Generate,
// Deform, Normals, UV; the table is studio-modifier-catalog.js), written to the stack of the selected mesh (`set-mesh-stack`).
// Every change is one scene operation batch, so it is one undo step; a shape of the Add menu becomes a mesh in the same step.

export { MODIFIER_LIMITS, MODIFIER_NAMES, MODIFIER_CHOICES, MODIFIER_CHOICE_GROUPS } from './studio-modifier-catalog.js';

/** The Add Modifier menu as cascading-menu groups (studio-cascade-menu.js): one category per kind, each row naming its modifier. */
export function modifierMenuGroups(choose) {
  return MODIFIER_CHOICE_GROUPS.map(group => ({
    title: group.title,
    icon: group.choices[0].icon,
    entries: group.choices.map(choice => ({ label: choice.title, icon: choice.icon, dataset: { modifier: choice.operation }, choose: () => choose(choice) })),
  }));
}

const ADD_PLACEHOLDER = 'Add Modifier';
// The height the menu needs below its button before it opens upward instead: the Search row and the four kinds.
const ADD_MENU_ROOM = 200;
const NO_SELECTION = 'Select a shape or a mesh to edit its material and modifiers.';
const NO_MESH = 'This object has no mesh to modify. Select a shape or a mesh.';
const VECTOR_PRECISION = 1000;
const SCENE_GEOMETRY_PREFIX = 'geo:';
const PRIMITIVE_TARGET_PREFIX = 'prim:';
const NONE_TARGET_VALUE = 'none';

/** Encodes a modifier target record (`{ geometry }` or inline primitive) into a compact `<select>` value. */
export function encodeSceneTargetValue(record, { optional = false } = {}) {
  if (optional && (record === null || record === undefined)) {
    return NONE_TARGET_VALUE;
  }
  if (record && typeof record === 'object' && typeof record.geometry === 'string' && record.geometry.length > 0) {
    return `${SCENE_GEOMETRY_PREFIX}${record.geometry}`;
  }
  const primitiveKey = record && typeof record === 'object' && Object.hasOwn(MODIFIER_TARGET_PRIMITIVES, record.type)
    ? record.type
    : 'box';
  return `${PRIMITIVE_TARGET_PREFIX}${primitiveKey}`;
}

/** Decodes a `<select>` value back into a recipe target record (`{ geometry }` or cloned inline primitive). */
export function decodeSceneTargetValue(encoded, { optional = false } = {}) {
  if (optional && encoded === NONE_TARGET_VALUE) {
    return undefined;
  }
  if (typeof encoded === 'string' && encoded.startsWith(SCENE_GEOMETRY_PREFIX)) {
    const geometryId = encoded.slice(SCENE_GEOMETRY_PREFIX.length);
    if (geometryId.length > 0) return { geometry: geometryId };
  }
  if (typeof encoded === 'string' && encoded.startsWith(PRIMITIVE_TARGET_PREFIX)) {
    const primitiveKey = encoded.slice(PRIMITIVE_TARGET_PREFIX.length);
    if (Object.hasOwn(MODIFIER_TARGET_PRIMITIVES, primitiveKey)) {
      return { ...MODIFIER_TARGET_PRIMITIVES[primitiveKey].spec };
    }
  }
  throw new RangeError(`Unknown scene target value "${String(encoded)}".`);
}

/** Lists scene nodes (excluding self and same geometry) followed by built-in primitive targets for modifier pickers. */
export function sceneTargetOptions(recipe, excludedNodeId, excludedGeometryId) {
  const options = [];
  const seenGeometries = new Set();
  for (const node of recipe?.nodes ?? []) {
    if (!node.geometry || node.id === excludedNodeId || node.geometry === excludedGeometryId) continue;
    if (seenGeometries.has(node.geometry)) continue;
    seenGeometries.add(node.geometry);
    options.push({ value: `${SCENE_GEOMETRY_PREFIX}${node.geometry}`, label: node.label || node.id });
  }
  for (const [key, entry] of Object.entries(MODIFIER_TARGET_PRIMITIVES)) {
    options.push({ value: `${PRIMITIVE_TARGET_PREFIX}${key}`, label: entry.label });
  }
  return options;
}

// A modifier an agent wrote that this panel has no fields for still shows, switches and moves; its name is its operation.
function titleOf(node, id) {
  if (id) return MODIFIERS[id].title;
  const words = node.op.replaceAll('_', ' ');
  return words[0].toUpperCase() + words.slice(1);
}

/** The geometry of the selected node when it can carry a stack (a mesh or a shape that becomes one), or why it cannot. */
function stackTargetOf(recipe, nodeId) {
  if (!nodeId) return { refusal: NO_SELECTION };
  const node = recipe.nodes.find(candidate => candidate.id === nodeId);
  const spec = nodeGeometrySpec(recipe, node);
  if (!spec || (spec.type !== 'mesh' && !CONVERTIBLE_PRIMITIVES.has(spec.type))) return { refusal: NO_MESH };
  return { nodeId, geometryId: spec.id ?? node.geometry ?? null, stack: spec.type === 'mesh' ? spec.stack ?? [] : [] };
}

/** Why the node cannot carry modifiers (not a mesh or a shape that becomes one, or nothing selected), or null when it can. */
export function modifierRefusalOf(controller, nodeId) {
  return stackTargetOf(controller.exportRecipe(), nodeId).refusal ?? null;
}

/**
 * Writes a stack to the node's geometry as one scene operation batch, one undo step. A shape becomes a mesh of its own first,
 * and a mesh a twin shares is copied, in the same step. Throws what the recipe refuses.
 */
function writeModifierStack(controller, nodeId, nextStack, { apply = 0 } = {}) {
  const own = planOwnMesh(controller.exportRecipe(), nodeId);
  const stackOperation = { type: 'set-mesh-stack', geometry: own.geometryId, stack: nextStack, ...(apply > 0 ? { apply } : {}) };
  controller.applyImportOperations([...own.operations, stackOperation], { detail: { kind: 'topology', nodeId } });
}

/** The Add Modifier operation: appends one modifier with its starting values to the node's stack. Throws a message that says why not. */
export function addModifier(controller, nodeId, operation) {
  if (!MODIFIERS[operation]) {
    throw new RangeError(`Unknown modifier "${String(operation)}". Use one of ${MODIFIER_NAMES.join(', ')}.`);
  }
  const target = stackTargetOf(controller.exportRecipe(), nodeId);
  if (target.refusal) throw new RangeError(target.refusal);
  writeModifierStack(controller, nodeId, [...target.stack, MODIFIERS[operation].create()]);
}

/**
 * The stack tab: one collapsible section per node of the stack of the selected object, and the Add Modifier menu under
 * them. The material editor has its own tab.
 * `builders` are the control builders of studio.js ({ createElement, createIcon, createIconButton, createVectorRow }).
 * `sync` re-reads the recipe, so an edit an agent makes or an undo shows up there.
 */
export function createModifierPanel({ documentReference, controller, announce, builders }) {
  const { createElement, createIcon, createIconButton, createVectorRow } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-modifiers' });
  // Add Modifier is a small cascading menu under its button: Search, then one row per kind with its modifiers beside it. It is a
  // popover inside the panel, so its lists are never cut off by the panel edge and it still shows in a recording of the page.
  const addButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-modifier-add',
    attributes: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
  }, createIcon(documentReference, 'modifiers'), createElement(documentReference, 'span', { textContent: ADD_PLACEHOLDER }), createIcon(documentReference, 'expand'));
  const addMenu = createElement(documentReference, 'div', { className: 'crucible-studio-popover crucible-studio-modifier-add-menu', hidden: true, attributes: { role: 'menu', 'aria-label': ADD_PLACEHOLDER, popover: 'auto' } });
  const createMenuRow = (label, unusedActionId, onChoose, iconName) => {
    const row = menuItem(iconName, label, {});
    row.addEventListener('click', event => onChoose(event));
    return row;
  };
  fillCascadeMenu(addMenu, { documentReference, createMenuItem: createMenuRow, groups: modifierMenuGroups(choice => chooseFromMenu(choice.operation)), searchLabel: 'Search the modifiers' });
  wireMenuKeyboard(addMenu);
  const emptyMessage = createElement(documentReference, 'p', { className: 'crucible-studio-modifier-empty' });
  const list = createElement(documentReference, 'div', { className: 'crucible-studio-modifier-list' });
  const bar = createElement(documentReference, 'div', { className: 'crucible-studio-modifier-bar' }, addButton, addMenu);
  element.append(emptyMessage, list, bar);

  let shownKey = null;
  let sections = [];
  let target = { refusal: NO_SELECTION };
  // Sections a person folded, by geometry and position, so a fold survives edits of the stack.
  const folded = new Set();
  // The section a drag started on; the section under the pointer carries data-drop while a drag is over it.
  let draggedIndex = null;

  function endDrag() {
    draggedIndex = null;
    for (const section of sections) delete section.container.dataset.drop;
  }

  function markDropTarget(index) {
    for (const section of sections) delete section.container.dataset.drop;
    if (index !== draggedIndex) sections[index].container.dataset.drop = index < draggedIndex ? 'before' : 'after';
  }

  // Applies the new stack as one batch. A shape becomes a mesh of its own first, and a mesh a twin shares is copied, in the same step.
  // The recipe checks the values; what it refuses is told to the person and the controls go back to the recipe.
  function writeStack(nextStack, { apply = 0 } = {}) {
    try {
      writeModifierStack(controller, target.nodeId, nextStack, { apply });
    } catch (error) {
      announce(error.message);
      sync();
    }
  }

  const replaceAt = (index, node) => target.stack.map((existing, position) => (position === index ? node : existing));

  function commitField(index, field, value) {
    const node = target.stack[index];
    const nextNode = withModifierField(node, modifierIdOf(node), field, value);
    if (nextNode.op === 'solidify' && nextNode.mode === 'complex' && !solidifyComplexLoaded()) {
      const targetNodeId = target.nodeId;
      import('./mesh-solidify-complex.js').then(() => {
        const latest = stackTargetOf(controller.exportRecipe(), targetNodeId);
        if (!latest.refusal && latest.stack[index]?.op === 'solidify') {
          writeStack(latest.stack.map((existing, position) => (position === index ? nextNode : existing)));
        }
      }, error => {
        announce(error?.message ?? String(error));
        sync();
      });
      return;
    }
    writeStack(replaceAt(index, nextNode));
  }

  function numberControl(index, field) {
    const input = createElement(documentReference, 'input', {
      type: 'number',
      min: String(field.min),
      max: String(field.max),
      step: String(field.control === 'integer' ? 1 : field.step),
      attributes: { 'aria-label': field.label },
    });
    input.addEventListener('change', () => {
      const typed = Number(input.value);
      if (input.value === '' || !Number.isFinite(typed)) {
        sync();
        return;
      }
      commitField(index, field, typed);
    });
    const unitMark = createElement(documentReference, 'span', { className: 'crucible-studio-prop-unit', attributes: { 'aria-hidden': 'true' } });
    return { container: createPropertyLine(documentReference, createElement, field.label, input, unitMark), setValue: value => { input.value = String(value); } };
  }

  function choiceControl(index, field) {
    const select = createElement(documentReference, 'select', { attributes: { 'aria-label': field.label } },
      ...field.choices.map(choice => createElement(documentReference, 'option', { value: choice.value, textContent: choice.label })));
    select.addEventListener('change', () => commitField(index, field, select.value));
    return { container: createPropertyLine(documentReference, createElement, field.label, select), setValue: value => { select.value = value; } };
  }

  function toggleControl(index, field) {
    const knob = createElement(documentReference, 'span', { className: 'crucible-studio-switch-knob', attributes: { 'aria-hidden': 'true' } });
    const button = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-switch',
      attributes: { role: 'switch', 'aria-checked': 'false', 'aria-label': field.label },
    }, knob);
    button.addEventListener('click', () => commitField(index, field, button.getAttribute('aria-checked') !== 'true'));
    return { container: createPropertyLine(documentReference, createElement, field.label, button), setValue: value => button.setAttribute('aria-checked', value ? 'true' : 'false') };
  }

  function vectorControl(index, field) {
    const row = createVectorRow(documentReference, field.label, values => commitField(index, field, values), { accessibleTitle: field.label });
    return { container: row.container, setValue: values => row.setValues(values, VECTOR_PRECISION) };
  }

  function sceneTargetControl(index, field) {
    const select = createElement(documentReference, 'select', {
      className: 'crucible-studio-modifier-target',
      attributes: { 'aria-label': field.label },
    });
    const optional = Boolean(field.optional);
    let optionsSignature = '';
    const refreshOptions = currentValue => {
      const options = sceneTargetOptions(controller.exportRecipe(), target.nodeId, target.geometryId);
      if (optional) {
        options.unshift({ value: NONE_TARGET_VALUE, label: 'None' });
      }
      const encoded = encodeSceneTargetValue(currentValue, { optional });
      if (!options.some(option => option.value === encoded)) {
        options.unshift({ value: encoded, label: encoded.replace(SCENE_GEOMETRY_PREFIX, '') });
      }
      const nextSignature = options.map(option => `${option.value}|${option.label}`).join('\n');
      if (nextSignature !== optionsSignature) {
        optionsSignature = nextSignature;
        select.replaceChildren(...options.map(option => createElement(documentReference, 'option', { value: option.value, textContent: option.label })));
      }
      select.value = encoded;
    };
    select.addEventListener('change', () => commitField(index, field, decodeSceneTargetValue(select.value, { optional })));
    return { container: createPropertyLine(documentReference, createElement, field.label, select), setValue: refreshOptions };
  }

  const CONTROL_BUILDERS = {
    integer: numberControl,
    number: numberControl,
    choice: choiceControl,
    toggle: toggleControl,
    vector: vectorControl,
    sceneTarget: sceneTargetControl,
  };

  function headerButton(iconName, label, action) {
    return createIconButton(documentReference, iconName, label, { dataset: { action } });
  }

  // A row of a menu: the icon and the word. The Add Modifier list and the block menu look the same.
  function menuItem(iconName, label, dataset) {
    const item = createElement(documentReference, 'button', { type: 'button', dataset, attributes: { role: 'menuitem' } }, createIcon(documentReference, iconName), createElement(documentReference, 'span', { textContent: label }));
    item.setAttribute('aria-disabled', 'false');
    return item;
  }

  function buildSection(node, index) {
    const id = modifierIdOf(node);
    const modifier = id ? MODIFIERS[id] : null;
    const title = titleOf(node, id);
    const foldKey = `${target.geometryId}:${index}`;
    const fieldRows = (modifier?.fields ?? []).map(field => ({ field, ...CONTROL_BUILDERS[field.control](index, field) }));
    const rows = createElement(documentReference, 'div', { className: 'crucible-studio-property-rows' }, ...fieldRows.map(row => {
      row.container.dataset.field = row.field.key;
      return row.container;
    }));
    const titleButton = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-modifier-title',
      attributes: { 'aria-expanded': 'true' },
    }, createIcon(documentReference, 'chevron'), createIcon(documentReference, modifier?.icon ?? 'modifiers'), createElement(documentReference, 'span', { textContent: title }));
    const visibility = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-switch crucible-studio-modifier-switch',
      attributes: { role: 'switch', 'aria-checked': 'true', 'aria-label': `Show ${title} in viewport` },
      dataset: { action: 'enable' },
    }, createElement(documentReference, 'span', { className: 'crucible-studio-switch-knob', attributes: { 'aria-hidden': 'true' } }));
    const up = menuItem('minimize', 'Move up', { action: 'up' });
    const down = menuItem('expand', 'Move down', { action: 'down' });
    const apply = menuItem('check', 'Apply', { action: 'apply' });
    const menu = createElement(documentReference, 'div', { className: 'crucible-studio-modifier-menu', hidden: true, attributes: { role: 'menu', 'aria-label': `${title} actions` } }, up, down, apply);
    const menuButton = createIconButton(documentReference, 'more', `${title} actions`, { attributes: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' } });
    const remove = headerButton('remove', `Delete ${title}`, 'remove');
    const grip = createIconButton(documentReference, 'grip', `Drag ${title} to reorder`, { className: 'crucible-studio-modifier-grip', draggable: true, dataset: { action: 'drag' } });
    const head = createElement(documentReference, 'div', { className: 'crucible-studio-modifier-head' }, grip, titleButton, visibility, menuButton, remove);
    const container = createElement(documentReference, 'div', { className: 'crucible-studio-modifier', dataset: { op: node.op, index: String(index) } }, head, menu, rows);

    const showOpen = open => {
      container.dataset.open = open ? 'true' : 'false';
      titleButton.setAttribute('aria-expanded', open ? 'true' : 'false');
      rows.hidden = !open;
    };
    showOpen(!folded.has(foldKey));
    titleButton.addEventListener('click', () => {
      const open = container.dataset.open !== 'true';
      if (open) folded.delete(foldKey);
      else folded.add(foldKey);
      showOpen(open);
    });
    const setMenuOpen = open => {
      menu.hidden = !open;
      menuButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    menuButton.addEventListener('click', () => setMenuOpen(menu.hidden));
    menu.addEventListener('click', () => setMenuOpen(false));
    visibility.addEventListener('click', () => {
      const { enabled, ...rest } = target.stack[index];
      writeStack(replaceAt(index, enabled === false ? rest : { ...rest, enabled: false }));
    });
    const swap = other => {
      const next = [...target.stack];
      [next[index], next[other]] = [next[other], next[index]];
      writeStack(next);
    };
    up.addEventListener('click', () => index > 0 && swap(index - 1));
    down.addEventListener('click', () => index < target.stack.length - 1 && swap(index + 1));
    // Apply bakes this modifier into the mesh as if it were first; the ones around it stay in the stack.
    apply.addEventListener('click', () => (target.stack[index].enabled === false ? announce(`Switch ${title} on to apply it, or delete it.`) : writeStack([target.stack[index], ...target.stack.filter((_, position) => position !== index)], { apply: 1 })));
    grip.addEventListener('dragstart', event => {
      draggedIndex = index;
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData?.('text/plain', String(index));
      }
    });
    grip.addEventListener('dragend', endDrag);
    container.addEventListener('dragover', event => {
      if (draggedIndex === null) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      markDropTarget(index);
    });
    container.addEventListener('drop', event => {
      if (draggedIndex === null) return;
      event.preventDefault();
      const from = draggedIndex;
      endDrag();
      if (from === index) return;
      const next = [...target.stack];
      next.splice(index, 0, ...next.splice(from, 1));
      writeStack(next);
    });
    remove.addEventListener('click', () => writeStack(target.stack.filter((_, position) => position !== index)));
    return { container, fieldRows, visibility, up, down, apply };
  }

  function rebuild() {
    sections = target.stack.map(buildSection);
    list.replaceChildren(...sections.map(section => section.container));
  }

  function setDisabled(button, disabled, reason) {
    button.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    if (disabled && reason) button.title = reason;
  }

  function showValues() {
    const last = target.stack.length - 1;
    sections.forEach((section, index) => {
      const node = target.stack[index];
      const enabled = node.enabled !== false;
      section.container.dataset.enabled = enabled ? 'true' : 'false';
      section.visibility.setAttribute('aria-checked', enabled ? 'true' : 'false');
      setDisabled(section.up, index === 0);
      setDisabled(section.down, index === last);
      for (const row of section.fieldRows) {
        row.container.hidden = row.field.visible ? !row.field.visible(node) : false;
        row.setValue(modifierFieldValue(node, row.field));
      }
    });
  }

  function sync() {
    const recipe = controller.exportRecipe();
    target = stackTargetOf(recipe, controller.selectedNodeId);
    const selectedNode = recipe.nodes.find(candidate => candidate.id === controller.selectedNodeId);
    bar.hidden = !selectedNode;
    element.dataset.state = target.refusal ? 'empty' : 'ready';
    emptyMessage.hidden = !target.refusal;
    emptyMessage.textContent = target.refusal ?? '';
    const full = !target.refusal && target.stack.length >= MODIFIER_LIMITS.maxStackNodes;
    addButton.disabled = Boolean(target.refusal) || full;
    if (addButton.disabled) setAddMenuOpen(false);
    addButton.title = full ? `A stack holds at most ${MODIFIER_LIMITS.maxStackNodes} modifiers.` : '';
    // The sections are drawn again only when the stack changes shape; a value edit leaves them, and the focus in them, alone.
    const key = target.refusal ? 'none' : `${target.nodeId}|${target.geometryId}|${target.stack.map(node => modifierIdOf(node) ?? `unedited:${node.op}`).join(',')}`;
    if (key !== shownKey) {
      shownKey = key;
      if (target.refusal) list.replaceChildren();
      else rebuild();
    }
    if (!target.refusal) showValues();
  }

  // The menu opens under its button, or over it when the panel foot leaves no room, and lines up with the button's start.
  function placeAddMenu() {
    const box = addButton.getBoundingClientRect?.();
    const windowHeight = documentReference.defaultView?.innerHeight;
    if (!box || !windowHeight) return;
    const opensUpward = box.bottom + ADD_MENU_ROOM > windowHeight;
    addMenu.style.left = `${Math.round(box.left)}px`;
    addMenu.style.top = opensUpward ? 'auto' : `${Math.round(box.bottom + 4)}px`;
    addMenu.style.bottom = opensUpward ? `${Math.round(windowHeight - box.top + 4)}px` : 'auto';
  }

  function setAddMenuOpen(open) {
    if (open) addMenu.showPopover?.();
    else addMenu.hidePopover?.();
  }

  // The popover opens and closes itself (its button, a click outside, Escape); the panel keeps hidden and the button in step.
  addMenu.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    addMenu.hidden = false;
    placeAddMenu();
  });
  addMenu.addEventListener('toggle', event => {
    const open = event.newState === 'open';
    addMenu.hidden = !open;
    addButton.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  // A browser that knows popover buttons toggles the menu itself and leaves it open across the click on its own button.
  if ('popoverTargetElement' in addButton) addButton.popoverTargetElement = addMenu;
  else addButton.addEventListener('click', () => setAddMenuOpen(addMenu.hidden));

  addMenu.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || addMenu.hidden) return;
    event.stopPropagation();
    setAddMenuOpen(false);
    addButton.focus?.();
  });

  function chooseFromMenu(operation) {
    setAddMenuOpen(false);
    addButton.focus?.();
    if (!MODIFIERS[operation] || target.refusal) return;
    if (operation === 'boolean' && !meshBooleansLoaded()) {
      const targetNodeId = target.nodeId;
      loadMeshBooleans().then(() => {
        const latest = stackTargetOf(controller.exportRecipe(), targetNodeId);
        if (!latest.refusal) writeStack([...latest.stack, MODIFIERS.boolean.create()]);
      }, error => {
        announce(error?.message ?? String(error));
        sync();
      });
      return;
    }
    writeStack([...target.stack, MODIFIERS[operation].create()]);
  }

  return { element, sync };
}

if (!hasStudioTab('modifiers')) {
  registerStudioTab({
    id: 'modifiers',
    label: 'Modifiers',
    order: 32,
    workspaces: everyPropertyWorkspace('modifiers', 32),
    bodyClassName: 'crucible-studio-panel-body crucible-studio-modifier-body',
    createPanel: ({ documentReference, controller, announce, builders }) => createModifierPanel({
      documentReference,
      controller,
      announce,
      builders,
    }),
  });
}
