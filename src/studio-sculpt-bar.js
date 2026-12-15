// The Sculpt mode controls: one compact row in the viewport (brush, size, strength, falloff, symmetry, Done) and, in the side panel,
// the sections for everything else. The brush picker is a bar popover. Every control calls the same handler it always did.
import { attachBarPopover } from './studio-bar-popover.js';
import { createSculptAssistSection } from './studio-sculpt-assist.js';
import { createDetailControls } from './studio-sculpt-detail.js';
import { createSculptGestureControls } from './studio-sculpt-gestures.js';
import { createSculptPanel, labelledLine, liftField, valueLine } from './studio-sculpt-panel.js';
import { createRadialControl } from './studio-sculpt-radial.js';
import { createStrokePanel } from './studio-sculpt-stroke-panel.js';
import { createSurfaceBrushControls } from './studio-sculpt-surface-brushes.js';
import { createSculptMaskFilterControls } from './studio-sculpt-mask-filters.js';
import {
  BRUSH_LABELS,
  DEFAULT_SCULPT_MULTIRES_LEVEL,
  FALLOFF_LABELS,
  MAX_SCULPT_DYNTOPO_DETAIL,
  MAX_SCULPT_MULTIRES_LEVEL,
  MAX_SCULPT_RADIUS,
  MAX_SCULPT_REMESH_RESOLUTION,
  MAX_SCULPT_STRENGTH,
  MIN_SCULPT_DYNTOPO_DETAIL,
  MIN_SCULPT_RADIUS,
  MIN_SCULPT_REMESH_RESOLUTION,
  MIN_SCULPT_STRENGTH,
  SCULPT_BRUSH_GROUPS,
  SCULPT_FALLOFFS,
} from './studio-sculpt-mode.js';

// The readout sits in the viewport's lower left corner; the row keeps 12 px clear of it.
const READOUT_CLEAR_PIXELS = 162;
const EDGE_PIXELS = 12;
const BAR_PADDING_PIXELS = 8;
// The drawer clears the viewport by 6 px more than its tab strip fills when closed and 4 px when open; these top the bar up to the 12 px between floating groups.
const CLOSED_DRAWER_GAP_PIXELS = 6;
const OPEN_DRAWER_GAP_PIXELS = 4;

const BAR_CSS = `
.crucible-studio-sculpt-bar.crucible-studio-island {
  position: absolute;
  inset-block: auto calc(var(--studio-edge) + var(--studio-timeline-dock-clear, 0px) + var(--studio-drawer-clear, 44px) + ${CLOSED_DRAWER_GAP_PIXELS}px);
  inset-inline: ${READOUT_CLEAR_PIXELS}px ${EDGE_PIXELS}px;
  margin-inline: auto;
  transform: none;
  inline-size: max-content;
  max-inline-size: calc(100% - ${READOUT_CLEAR_PIXELS + EDGE_PIXELS}px);
  display: flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: var(--studio-space-12);
  padding: ${BAR_PADDING_PIXELS}px;
  z-index: 6;
}
.crucible-studio[data-drawer-open="true"] .crucible-studio-sculpt-bar.crucible-studio-island {
  inset-block-end: calc(var(--studio-edge) + var(--studio-timeline-dock-clear, 0px) + var(--studio-drawer-clear, 272px) + ${OPEN_DRAWER_GAP_PIXELS}px);
}
.crucible-studio-sculpt-bar[hidden], .crucible-studio-sculpt-group[hidden] { display: none; }
.crucible-studio-sculpt-row { display: flex; flex-wrap: nowrap; align-items: center; gap: var(--studio-space-12); }
.crucible-studio-sculpt-row > * { flex: none; }
.crucible-studio-sculpt-bar > * { flex: none; }
.crucible-studio-sculpt-group { display: flex; align-items: center; gap: var(--studio-space-4); }
.crucible-studio-sculpt-bar .crucible-studio-sculpt-chip,
.crucible-studio-sculpt-bar .crucible-studio-sculpt-select { min-block-size: 28px; }
.crucible-studio-sculpt-bar .crucible-studio-prop,
.crucible-studio-sculpt-field { display: flex; align-items: center; gap: var(--studio-space-4); min-block-size: 28px; font-size: 12px; color: var(--studio-muted); }
.crucible-studio-sculpt-bar .crucible-studio-prop-head { flex: none; padding: 0; font-size: 12px; }
.crucible-studio-sculpt-bar .crucible-studio-prop-label { overflow: visible; text-overflow: clip; }
.crucible-studio-sculpt-bar .crucible-studio-prop > select { flex: none; inline-size: 112px; min-inline-size: 112px; padding-inline: var(--studio-space-8) var(--studio-space-24); justify-content: flex-start; text-align: start; text-align-last: start; }
.crucible-studio-sculpt-chip {
  border: 1px solid transparent;
  border-radius: var(--studio-radius-control);
  background: transparent;
  color: var(--studio-text);
  font-family: var(--studio-font);
  font-size: 12px;
  line-height: 1.2;
  padding: var(--studio-space-4) var(--studio-space-8);
  cursor: pointer;
}
.crucible-studio-sculpt-chip:hover { background: color-mix(in srgb, var(--studio-text) 8%, transparent); }
.crucible-studio-sculpt-chip[data-sculpt-done="true"] { background: color-mix(in srgb, var(--studio-text) 10%, transparent); }
.crucible-studio-sculpt-chip[aria-pressed="true"] { background: color-mix(in srgb, var(--studio-accent) 24%, transparent); color: var(--studio-accent); }
.crucible-studio-sculpt-slider { inline-size: 72px; block-size: 28px; margin: 0; accent-color: var(--studio-accent); }
.crucible-studio-sculpt-brush-button { display: inline-flex; align-items: center; gap: var(--studio-space-4); }
.crucible-studio .crucible-studio-sculpt-brush-menu.crucible-studio-bar-popover {
  display: grid;
  grid-template-columns: repeat(3, max-content);
  align-items: start;
  gap: var(--studio-space-12);
  min-inline-size: 0;
}
.crucible-studio .crucible-studio-sculpt-brush-menu.crucible-studio-bar-popover[hidden] { display: none; }
.crucible-studio .crucible-studio-sculpt-brush-group { display: grid; gap: 0; align-content: start; }
.crucible-studio .crucible-studio-sculpt-brush-menu .crucible-studio-bar-popover-title { margin: 0; padding: var(--studio-space-4) var(--studio-space-8); }
.crucible-studio .crucible-studio-sculpt-brush-menu .crucible-studio-bar-choice { justify-content: flex-start; min-block-size: 28px; }
`;

function ensureStyles(documentReference) {
  if (documentReference.querySelector?.('style[data-sculpt-bar]')) return;
  const style = documentReference.createElement('style');
  style.dataset.sculptBar = 'true';
  style.textContent = BAR_CSS;
  (documentReference.head ?? documentReference.documentElement)?.append(style);
}

function build(documentReference, tag, properties = {}, ...children) {
  const element = documentReference.createElement(tag);
  if (properties.className) element.className = properties.className;
  if (properties.textContent !== undefined) element.textContent = properties.textContent;
  for (const [name, value] of Object.entries(properties.attributes ?? {})) element.setAttribute(name, value);
  for (const [key, value] of Object.entries(properties.dataset ?? {})) element.dataset[key] = value;
  element.append(...children);
  return element;
}

function numberAttributes(minimum, maximum, step, value, label) {
  return { type: 'number', min: String(minimum), max: String(maximum), step: String(step), value: String(value), 'aria-label': label };
}

/**
 * Sculpt Mode controls. `element` is the one-row bar for the viewport. `panelElement` holds the side panel sections; it goes into
 * `panelHost` when one is given (the Object tab of the inspector) and otherwise into the bar element itself.
 */
export function createSculptBar({ documentReference, sculptMode, onLeave = () => sculptMode.leave(), onUpdate = () => {}, presetStorage, panelHost = null, groups, createIcon = null, panelTab = null } = {}) {
  ensureStyles(documentReference);
  const changed = () => {
    sync();
    onUpdate();
  };
  const onClick = (button, run) => button.addEventListener('click', () => {
    run();
    changed();
  });
  const actionButton = (label, datasetKey, run, ariaLabel = label) => {
    const button = build(documentReference, 'button', { className: 'crucible-studio-sculpt-chip', textContent: 'Apply', dataset: { [datasetKey]: 'true' }, attributes: { type: 'button', 'aria-label': ariaLabel } });
    onClick(button, run);
    return button;
  };
  const field = (caption, control) => build(documentReference, 'label', { className: 'crucible-studio-sculpt-field' }, build(documentReference, 'span', { textContent: caption }), control);
  const numberField = (caption, datasetKey, attributes, apply) => {
    const input = build(documentReference, 'input', { className: 'crucible-studio-sculpt-number', dataset: { [datasetKey]: 'true' }, attributes });
    input.addEventListener('change', () => {
      const parsed = Number(input.value);
      if (input.value !== '' && Number.isFinite(parsed)) apply(parsed);
      changed();
    });
    return { input, label: liftField(documentReference, field(caption, input)) };
  };
  const rangeInput = (label, minimum, maximum, value, apply) => {
    const input = build(documentReference, 'input', { className: 'crucible-studio-sculpt-slider', attributes: { type: 'range', min: String(minimum), max: String(maximum), step: '0.01', value: String(value), 'aria-label': label } });
    input.addEventListener('input', () => {
      apply(Number(input.value));
      changed();
    });
    return input;
  };

  // The brush picker.
  const brushButtons = [];
  const brushGroups = SCULPT_BRUSH_GROUPS.map(group => {
    const buttons = group.brushes.map(name => {
      const button = build(documentReference, 'button', {
        className: 'crucible-studio-bar-choice',
        dataset: { sculptBrush: name, sculptBrushGroup: group.id },
        attributes: { type: 'button', role: 'menuitemradio', 'aria-pressed': name === sculptMode.brush ? 'true' : 'false', 'aria-checked': name === sculptMode.brush ? 'true' : 'false' },
      }, build(documentReference, 'span', { textContent: BRUSH_LABELS[name] ?? name }));
      button.addEventListener('click', () => {
        sculptMode.setBrush(name);
        brushPopover.setOpen(false);
        brushButton.focus();
        changed();
      });
      brushButtons.push(button);
      return button;
    });
    return build(documentReference, 'div', { className: 'crucible-studio-sculpt-brush-group', dataset: { sculptGroup: group.id } },
      build(documentReference, 'p', { className: 'crucible-studio-bar-popover-title crucible-studio-sculpt-group-title', textContent: group.label }), ...buttons);
  });
  const brushName = build(documentReference, 'span', { textContent: BRUSH_LABELS[sculptMode.brush] ?? sculptMode.brush });
  const brushButton = build(documentReference, 'button', {
    className: 'crucible-studio-sculpt-chip crucible-studio-sculpt-brush-button',
    dataset: { sculptBrushMenu: 'true' },
    attributes: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Sculpt brush' },
  }, ...(createIcon ? [createIcon(documentReference, 'edit')] : []), brushName, ...(createIcon ? [createIcon(documentReference, 'expand')] : []));
  const brushMenu = build(documentReference, 'div', {
    className: 'crucible-studio-sculpt-brush-menu crucible-studio-bar-popover crucible-studio-island',
    attributes: { role: 'menu', 'aria-label': 'Sculpt brushes' },
  }, ...brushGroups);
  brushMenu.addEventListener('keydown', event => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!step && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const position = brushButtons.indexOf(documentReference.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? brushButtons.length - 1 : (position + step + brushButtons.length) % brushButtons.length;
    brushButtons[next].focus();
  });

  const radiusInput = rangeInput('Sculpt brush radius', MIN_SCULPT_RADIUS, MAX_SCULPT_RADIUS, sculptMode.radius, value => sculptMode.setRadius(value));
  const strengthInput = rangeInput('Sculpt brush strength', MIN_SCULPT_STRENGTH, MAX_SCULPT_STRENGTH, sculptMode.strength, value => sculptMode.setStrength(value));
  const sizeField = field('Size', radiusInput);
  const strengthField = field('Strength', strengthInput);

  const falloffSelect = build(documentReference, 'select', { className: 'crucible-studio-sculpt-select', dataset: { sculptFalloff: 'true' }, attributes: { 'aria-label': 'Sculpt brush falloff' } },
    ...SCULPT_FALLOFFS.map(curve => build(documentReference, 'option', { textContent: FALLOFF_LABELS[curve] ?? curve, attributes: { value: curve } })));
  falloffSelect.value = sculptMode.falloff;
  falloffSelect.addEventListener('change', () => {
    sculptMode.setFalloff(falloffSelect.value);
    changed();
  });
  const falloffField = liftField(documentReference, field('Falloff', falloffSelect));

  const symmetryButtons = ['x', 'y', 'z'].map(axis => {
    const button = build(documentReference, 'button', { className: 'crucible-studio-sculpt-chip', textContent: axis.toUpperCase(), dataset: { sculptSymmetry: axis }, attributes: { type: 'button', 'aria-pressed': 'false', 'aria-label': `Mirror sculpt strokes on ${axis.toUpperCase()}` } });
    onClick(button, () => sculptMode.toggleSymmetry(axis));
    return button;
  });
  const symmetryAxes = build(documentReference, 'div', { className: 'crucible-studio-sculpt-group' }, ...symmetryButtons);
  const symmetryWide = build(documentReference, 'div', { className: 'crucible-studio-sculpt-group' }, build(documentReference, 'span', { className: 'crucible-studio-sculpt-label', textContent: 'Sym' }), symmetryAxes);
  const symmetryLine = valueLine(documentReference, 'Symmetry');

  const doneButton = build(documentReference, 'button', { className: 'crucible-studio-sculpt-chip', textContent: 'Done', dataset: { sculptDone: 'true' }, attributes: { type: 'button' } });
  doneButton.addEventListener('click', () => onLeave());

  // Topology.
  const resolution = numberField('Res', 'sculptRemeshResolution', numberAttributes(MIN_SCULPT_REMESH_RESOLUTION, MAX_SCULPT_REMESH_RESOLUTION, 4, sculptMode.remeshResolution, 'Voxel remesh resolution'), value => sculptMode.setRemeshResolution(value));
  const remeshButton = actionButton('Voxel Remesh', 'sculptRemesh', () => sculptMode.voxelRemesh({ resolution: sculptMode.remeshResolution }), 'Voxel remesh sculpt mesh');
  const multires = numberField('Level', 'sculptMultiresLevel', numberAttributes(DEFAULT_SCULPT_MULTIRES_LEVEL, MAX_SCULPT_MULTIRES_LEVEL, 1, sculptMode.multiresLevel, 'Multires level'), value => sculptMode.setMultiresLevel(value));
  const multiresButton = actionButton('Apply Multires', 'sculptMultiresApply', () => sculptMode.applyMultires({ level: sculptMode.multiresLevel }), 'Apply multires level');
  const dyntopoToggle = build(documentReference, 'button', { className: 'crucible-studio-sculpt-chip', textContent: 'Dyntopo', dataset: { sculptDyntopo: 'true' }, attributes: { type: 'button', 'aria-pressed': sculptMode.dyntopoEnabled ? 'true' : 'false', 'aria-label': 'Toggle dynamic topology detail' } });
  onClick(dyntopoToggle, () => sculptMode.toggleDyntopo());
  const dyntopoDetail = numberField('Detail size', 'sculptDyntopoDetail', numberAttributes(MIN_SCULPT_DYNTOPO_DETAIL, MAX_SCULPT_DYNTOPO_DETAIL, 0.01, sculptMode.dyntopoDetail, 'Dyntopo detail size'), value => sculptMode.setDyntopoDetail(value));

  // Mask and face sets.
  const maskButtons = [
    actionButton('Invert Mask', 'sculptMaskInvert', () => sculptMode.invertMask()),
    actionButton('Clear Mask', 'sculptMaskClear', () => sculptMode.clearMask()),
    actionButton('Smooth Mask', 'sculptMaskSmooth', () => sculptMode.smoothMask()),
    actionButton('Hide Masked', 'sculptMaskHide', () => sculptMode.hideMasked()),
  ];
  const faceSet = numberField('Active set', 'sculptFaceSetId', { type: 'number', min: '1', max: '999', step: '1', value: String(sculptMode.activeFaceSet), 'aria-label': 'Active face set ID' }, value => {
    if (value >= 1) sculptMode.setActiveFaceSet(value);
  });
  const faceSetButtons = [
    actionButton('Show All Face Sets', 'sculptFaceSetsShowAll', () => sculptMode.showAllFaceSets()),
    actionButton('Extract Active Face Set', 'sculptFaceSetExtract', () => sculptMode.extractActiveFaceSet()),
  ];

  sculptMode.setRedrawWake(onUpdate);
  const gestureControls = createSculptGestureControls({ documentReference, gestures: sculptMode.gestures, onUpdate });
  const detailControls = createDetailControls({ documentReference, sculptMode, detailTool: sculptMode.detail, onUpdate });
  const assistRow = createSculptAssistSection({ documentReference, sculptMode, onUpdate });
  const radialControl = createRadialControl({ documentReference, radialState: sculptMode.radial, onUpdate });
  const surfaceControls = createSurfaceBrushControls({ documentReference, sculptMode, surfaceState: sculptMode.surfaceBrushes, onUpdate });
  const strokePanel = createStrokePanel({ documentReference, sculptMode, onUpdate, storage: presetStorage });
  const refineEdgeLabel = liftField(documentReference, detailControls.element.children[0].children[1]);
  const refineCollapseLabel = liftField(documentReference, detailControls.element.children[1]);
  const [, assistForm, ...assistPresets] = [...assistRow.children];

  const actionRow = (label, button) => valueLine(documentReference, label, button);
  const maskFilterControls = createSculptMaskFilterControls({
    documentReference,
    maskFilters: sculptMode.maskFilters,
    onUpdate: changed,
    actionButton,
    actionRow,
    numberField,
    valueLine,
  });
  const toggleRow = (label, button) => {
    button.textContent = button.getAttribute('aria-pressed') === 'true' ? 'On' : 'Off';
    return valueLine(documentReference, label, button);
  };
  const stateToggles = [dyntopoToggle, detailControls.toggle];
  for (const toggle of stateToggles) toggle.textContent = 'Off';
  strokePanel.trigger.textContent = 'Open';
  const sections = [
    { id: 'brush', title: 'Brush', rows: [falloffField, symmetryLine] },
    {
      id: 'topology',
      title: 'Topology',
      rows: [
        resolution.label, actionRow('Remesh', remeshButton),
        multires.label, actionRow('Multires', multiresButton),
        toggleRow('Dyntopo', dyntopoToggle), dyntopoDetail.label,
        toggleRow('Refine', detailControls.toggle), refineEdgeLabel, refineCollapseLabel,
      ],
    },
    {
      id: 'mask',
      title: 'Mask',
      rows: [
        actionRow('Invert', maskButtons[0]),
        actionRow('Clear', maskButtons[1]),
        actionRow('Smooth', maskButtons[2]),
        actionRow('Hide', maskButtons[3]),
        ...maskFilterControls.maskExtraRows,
      ],
    },
    { id: 'filters', title: 'Filters', rows: maskFilterControls.filterRows },
    { id: 'faceSets', title: 'Face sets', rows: [faceSet.label, actionRow('Show all', faceSetButtons[0]), actionRow('Extract', faceSetButtons[1])] },
    {
      id: 'stroke',
      title: 'Stroke',
      rows: [
        valueLine(documentReference, 'Radial', radialControl.axisSelect),
        labelledLine(documentReference, radialControl.stepper, 'Repeats'),
        ...surfaceControls.fields.map(label => liftField(documentReference, label)),
        actionRow('Options', strokePanel.trigger),
        strokePanel.popover,
      ],
    },
    { id: 'gesture', title: 'Gesture', rows: gestureControls.fields.map(label => liftField(documentReference, label)) },
    { id: 'assist', title: 'Assist', rows: [labelledLine(documentReference, assistForm, 'Prompt'), ...assistPresets.map(button => actionRow('Preset', button))] },
  ];
  const panel = createSculptPanel({ documentReference, sections, groups, createIcon });
  panel.element.hidden = true;

  const row = build(documentReference, 'div', { className: 'crucible-studio-sculpt-row', dataset: { sculptRow: 'true' } },
    build(documentReference, 'div', { className: 'crucible-studio-sculpt-group' }, brushButton), sizeField, strengthField, falloffField, symmetryWide, doneButton);
  const element = build(documentReference, 'div', { className: 'crucible-studio-sculpt-bar crucible-studio-island', attributes: { role: 'toolbar', 'aria-label': 'Sculpt tools' } }, row, brushMenu);
  element.hidden = true;
  const brushPopover = attachBarPopover({ documentReference, bar: element, button: brushButton, panel: brushMenu, opens: 'below' });
  brushButton.addEventListener('click', () => {
    if (brushPopover.isOpen) brushButtons.find(button => button.dataset.sculptBrush === sculptMode.brush)?.focus();
  });
  if (panelHost) panelHost.prepend(panel.element);
  else element.append(panel.element);

  // One row, always: when the whole row does not fit beside the readout, falloff and symmetry move to the Brush section.
  let compact = false;
  function place(nextCompact) {
    compact = nextCompact;
    if (compact) {
      symmetryLine.append(symmetryAxes);
      panel.sections.brush.querySelector('.crucible-studio-property-rows').append(falloffField, symmetryLine);
    } else {
      symmetryWide.append(symmetryAxes);
      row.insertBefore(falloffField, symmetryWide);
    }
    panel.sections.brush.hidden = !compact;
    symmetryWide.hidden = compact;
  }
  function fitRow() {
    const host = element.parentElement;
    if (!host?.clientWidth || element.hidden) return;
    place(false);
    const needed = row.getBoundingClientRect().width + 2 * BAR_PADDING_PIXELS;
    place(needed > host.clientWidth - READOUT_CLEAR_PIXELS - EDGE_PIXELS);
  }
  place(false);
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitRow()) : null;
  let wasActive = false;
  let tabBefore = null;

  function sync() {
    const active = sculptMode.active;
    const wasActiveBefore = wasActive;
    wasActive = active;
    element.hidden = !active;
    panel.element.hidden = !active;
    if (active && !wasActiveBefore) {
      if (panelTab) {
        tabBefore = panelTab.current();
        panelTab.select('node');
      }
      if (element.parentElement) observer?.observe(element.parentElement);
      fitRow();
    } else if (!active && wasActiveBefore) {
      brushPopover.setOpen(false);
      observer?.disconnect();
      if (panelTab && tabBefore && tabBefore !== 'node' && panelTab.current() === 'node') panelTab.select(tabBefore);
      tabBefore = null;
    }
    brushName.textContent = BRUSH_LABELS[sculptMode.brush] ?? sculptMode.brush;
    for (const button of brushButtons) {
      const pressed = button.dataset.sculptBrush === sculptMode.brush ? 'true' : 'false';
      button.setAttribute('aria-pressed', pressed);
      button.setAttribute('aria-checked', pressed);
    }
    const axes = new Set(sculptMode.symmetry);
    for (const button of symmetryButtons) button.setAttribute('aria-pressed', axes.has(button.dataset.sculptSymmetry) ? 'true' : 'false');
    radiusInput.value = String(sculptMode.radius);
    strengthInput.value = String(sculptMode.strength);
    falloffSelect.value = sculptMode.falloff;
    resolution.input.value = String(sculptMode.remeshResolution);
    multires.input.value = String(sculptMode.multiresLevel);
    dyntopoToggle.setAttribute('aria-pressed', sculptMode.dyntopoEnabled ? 'true' : 'false');
    dyntopoToggle.textContent = sculptMode.dyntopoEnabled ? 'On' : 'Off';
    dyntopoDetail.input.value = String(sculptMode.dyntopoDetail);
    faceSet.input.value = String(sculptMode.activeFaceSet);
    detailControls.sync();
    detailControls.toggle.textContent = detailControls.toggle.getAttribute('aria-pressed') === 'true' ? 'On' : 'Off';
    gestureControls.sync();
    strokePanel.sync();
    radialControl.sync();
    surfaceControls.sync();
    maskFilterControls.sync();
  }

  return Object.freeze({ element, panelElement: panel.element, sync, dispose: () => {
    strokePanel.close();
    observer?.disconnect();
    brushPopover.dispose();
  } });
}
