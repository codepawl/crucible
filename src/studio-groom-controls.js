// The groom brush rows of the hair card in the Physics & Rig tab (#3881): one toggle, the brush kind, its radius and strength.
import { GROOM_BRUSH_KINDS, GROOM_KIND_HINTS } from './studio-groom-strokes.js';

const RADIUS_RANGE = Object.freeze({ min: '0.01', max: '1', step: '0.01' });
const STRENGTH_RANGE = Object.freeze({ min: '0', max: '1', step: '0.05' });
const SPACING_RANGE = Object.freeze({ min: '0', max: '0.25', step: '0.005' });
const DENSITY_MODES = Object.freeze([
  Object.freeze({ id: 'both', label: 'both' }),
  Object.freeze({ id: 'add', label: 'add' }),
  Object.freeze({ id: 'remove', label: 'remove' }),
]);

/** Rows to put in the hair card. `brush` is a groom brush; `onChange` redraws the panel when the toggle flips. */
export function createGroomControls({ documentReference, builders, brush, onChange = () => {} }) {
  const { createElement } = builders;
  const row = (label, control) => createElement(
    documentReference,
    'label',
    { className: 'crucible-studio-sim-field' },
    createElement(documentReference, 'span', { className: 'crucible-studio-sim-field-label', textContent: label }),
    control,
  );
  const toggle = createElement(documentReference, 'button', {
    type: 'button',
    textContent: brush.state.armed ? 'Groom brush on: drag on the hair' : 'Groom hair with a brush',
    attributes: { 'aria-pressed': String(brush.state.armed) },
  });
  toggle.addEventListener('click', () => {
    if (brush.state.armed) brush.disarm();
    else brush.state.armed = true;
    onChange();
  });
  const kind = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Groom brush', title: GROOM_KIND_HINTS[brush.state.kind] } },
    ...GROOM_BRUSH_KINDS.map(name => createElement(documentReference, 'option', { value: name, textContent: name, attributes: { title: GROOM_KIND_HINTS[name] } })),
  );
  kind.value = brush.state.kind;
  kind.addEventListener('change', () => {
    brush.state.kind = kind.value;
    kind.title = GROOM_KIND_HINTS[kind.value];
    onChange();
  });
  const densityModeSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Density mode', title: 'Whether the density brush fills gaps, thins crowded roots, or both' } },
    ...DENSITY_MODES.map(entry => createElement(documentReference, 'option', { value: entry.id, textContent: entry.label })),
  );
  densityModeSelect.value = brush.state.densityMode ?? 'both';
  densityModeSelect.addEventListener('change', () => {
    brush.state.densityMode = densityModeSelect.value;
  });
  const slider = (label, field, range, title = undefined) => {
    const attributes = title ? { 'aria-label': label, title } : { 'aria-label': label };
    const input = createElement(documentReference, 'input', { type: 'range', ...range, value: String(brush.state[field] ?? 0), attributes });
    input.addEventListener('input', () => {
      brush.state[field] = Number(input.value);
    });
    return row(label, input);
  };
  const densityControls = brush.state.kind === 'density'
    ? [row('Density mode', densityModeSelect), slider('Spacing', 'densitySpacing', SPACING_RANGE, '0 computes spacing from Radius and Strength automatically')]
    : [];
  return [
    createElement(documentReference, 'div', { className: 'crucible-studio-sim-actions' }, toggle),
    ...(brush.state.armed ? [row('Brush', kind), slider('Radius', 'radius', RADIUS_RANGE), slider('Strength', 'strength', STRENGTH_RANGE), ...densityControls] : []),
  ];
}
