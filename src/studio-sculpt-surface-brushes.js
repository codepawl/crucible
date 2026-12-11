// Studio sculpt bar parts for the three surface brushes (clayThumb, boundary, color; library: src/sculpt-surface-brushes.js):
// the brush settings that ride on each stroke and the two controls that only show for their brush, a colour picker for
// the color brush and a mode choice for the boundary brush.

import { BOUNDARY_MODES } from './sculpt-surface-brushes.js';

export const DEFAULT_SURFACE_BRUSH_COLOR = Object.freeze([0.85, 0.3, 0.2]);
export const DEFAULT_BOUNDARY_MODE = 'bend';

const BOUNDARY_MODE_LABELS = Object.freeze({ bend: 'Bend', expand: 'Expand' });
const COLOR_CHANNELS = 3;

/** `[r, g, b]` from 0 to 1 as a `#rrggbb` value for a colour input. */
export function colorToHex(color) {
  return `#${color.map(channel => Math.round(Math.min(1, Math.max(0, channel)) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** A `#rrggbb` value as `[r, g, b]` from 0 to 1; throws for anything else. */
export function hexToColor(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new TypeError(`Sculpt colour must be a #rrggbb value, such as #d94d33; got ${JSON.stringify(hex)?.slice(0, 20)}.`);
  }
  return Array.from({ length: COLOR_CHANNELS }, (_unused, channel) => Math.round((parseInt(hex.slice(1 + channel * 2, 3 + channel * 2), 16) / 255) * 1e4) / 1e4);
}

export function createSurfaceBrushState() {
  let color = [...DEFAULT_SURFACE_BRUSH_COLOR];
  let boundaryMode = DEFAULT_BOUNDARY_MODE;
  return {
    get color() { return [...color]; },
    get boundaryMode() { return boundaryMode; },
    setColor(value) {
      color = hexToColor(typeof value === 'string' ? value : colorToHex(value));
      return [...color];
    },
    setBoundaryMode(value) {
      if (!BOUNDARY_MODES.includes(value)) {
        throw new RangeError(`Boundary mode must be one of ${BOUNDARY_MODES.join(', ')}, not "${String(value)}".`);
      }
      boundaryMode = value;
      return boundaryMode;
    },
    /** The fields a stroke of this brush carries beyond the common ones. */
    strokeFieldsFor(brushName) {
      if (brushName === 'color') return { color: [...color] };
      if (brushName === 'boundary') return { mode: boundaryMode };
      return {};
    },
  };
}

const SURFACE_CSS = `
.crucible-studio-sculpt-surface { flex-wrap: nowrap; }
.crucible-studio-sculpt-surface[hidden],
[data-sculpt-surface-controls][hidden] { display: none; }
.crucible-studio-sculpt-surface select { inline-size: auto; }
.crucible-studio-sculpt-surface input[type="color"] { inline-size: 36px; block-size: 28px; padding: 0; border: 0; background: none; cursor: pointer; }
`;

function ensureStyles(documentReference) {
  if (documentReference.querySelector?.('style[data-sculpt-surface]')) return;
  const style = documentReference.createElement('style');
  style.dataset.sculptSurface = 'true';
  style.textContent = SURFACE_CSS;
  (documentReference.head ?? documentReference.documentElement)?.append(style);
}

function create(documentReference, tag, properties = {}, ...children) {
  const created = documentReference.createElement(tag);
  if (properties.className) created.className = properties.className;
  if (properties.textContent !== undefined) created.textContent = properties.textContent;
  Object.assign(created.dataset, properties.dataset ?? {});
  for (const [name, value] of Object.entries(properties.attributes ?? {})) created.setAttribute(name, value);
  created.append(...children);
  return created;
}

/** The colour picker (shown for the color brush) and the boundary mode select (shown for the boundary brush). */
export function createSurfaceBrushControls({ documentReference, sculptMode, surfaceState, onUpdate = () => {} }) {
  ensureStyles(documentReference);
  const colorInput = create(documentReference, 'input', {
    dataset: { sculptSurfaceColor: 'true' },
    attributes: { type: 'color', 'aria-label': 'Sculpt colour brush colour' },
  });
  colorInput.addEventListener('input', () => {
    surfaceState.setColor(colorInput.value);
    onUpdate();
  });
  const modeSelect = create(
    documentReference,
    'select',
    { className: 'crucible-studio-sculpt-select', dataset: { sculptBoundaryMode: 'true' }, attributes: { 'aria-label': 'Boundary brush mode' } },
    ...BOUNDARY_MODES.map(mode => create(documentReference, 'option', { textContent: BOUNDARY_MODE_LABELS[mode] ?? mode, attributes: { value: mode } })),
  );
  modeSelect.addEventListener('change', () => {
    surfaceState.setBoundaryMode(modeSelect.value);
    onUpdate();
  });
  const colorField = create(documentReference, 'label', { className: 'crucible-studio-sculpt-field crucible-studio-sculpt-surface', dataset: { sculptSurfaceField: 'color' } },
    create(documentReference, 'span', { textContent: 'Colour' }), colorInput);
  const modeField = create(documentReference, 'label', { className: 'crucible-studio-sculpt-field crucible-studio-sculpt-surface', dataset: { sculptSurfaceField: 'boundary' } },
    create(documentReference, 'span', { textContent: 'Border' }), modeSelect);
  const element = create(documentReference, 'span', { className: 'crucible-studio-sculpt-group', dataset: { sculptSurfaceControls: 'true' } }, colorField, modeField);

  function sync() {
    colorInput.value = colorToHex(surfaceState.color);
    modeSelect.value = surfaceState.boundaryMode;
    colorField.hidden = sculptMode.brush !== 'color';
    modeField.hidden = sculptMode.brush !== 'boundary';
    element.hidden = colorField.hidden && modeField.hidden;
  }
  sync();
  return Object.freeze({ element, sync, fields: [colorField, modeField] });
}
