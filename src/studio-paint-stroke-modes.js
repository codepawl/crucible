// The stroke mode controls of the Paint tab (#3875): blend mode, mirror symmetry axes and surface/camera projection.
// The choices come from the library (paint-stroke-modes.js), and the brush state they write is read by strokeFromBrush
// (studio-paint-strokes.js) into both texture paint strokes and vertex color brush edits.
import { PAINT_BLEND_MODES, PAINT_PROJECTIONS, PAINT_SYMMETRY_AXES } from './paint-stroke-modes.js';

const PROJECTION_LABELS = Object.freeze({ '3d': '3D Brush', surface: 'Surface', camera: 'Camera' });

function capitalized(word) {
  return word[0].toUpperCase() + word.slice(1);
}

/** The brush state a fresh Paint tab starts with: normal blend, no mirror axes and 3D brush projection. */
export function defaultStrokeModes() {
  return { blend: 'normal', symmetry: [], projection: '3d' };
}

function buildBlendRow(createElement, documentReference, brushState, onChange) {
  const select = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-paint-select', attributes: { 'aria-label': 'Stroke blend mode' }, dataset: { paintStrokeBlend: 'blend' } },
    ...PAINT_BLEND_MODES.map(mode => createElement(documentReference, 'option', { value: mode, textContent: capitalized(mode) })),
  );
  select.value = brushState.blend;
  select.addEventListener('change', () => {
    brushState.blend = select.value;
    onChange();
  });
  return createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-row' },
    createElement(documentReference, 'span', { className: 'crucible-studio-paint-label', textContent: 'Blend' }),
    select,
  );
}

function buildSymmetryRow(createElement, documentReference, brushState, onChange) {
  const buttons = PAINT_SYMMETRY_AXES.map(axis => {
    const button = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-paint-btn',
      textContent: axis.toUpperCase(),
      dataset: { paintStrokeSymmetry: axis },
      attributes: { 'aria-pressed': brushState.symmetry.includes(axis) ? 'true' : 'false', 'aria-label': `Mirror across ${axis.toUpperCase()}` },
    });
    button.addEventListener('click', () => {
      const on = !brushState.symmetry.includes(axis);
      brushState.symmetry = PAINT_SYMMETRY_AXES.filter(candidate => (candidate === axis ? on : brushState.symmetry.includes(candidate)));
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
      onChange();
    });
    return button;
  });
  return createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-row' },
    createElement(documentReference, 'span', { className: 'crucible-studio-paint-label', textContent: 'Mirror' }),
    createElement(documentReference, 'div', { className: 'crucible-studio-paint-actions' }, ...buttons),
  );
}

function buildProjectionRow(createElement, documentReference, brushState, onChange) {
  const select = createElement(
    documentReference,
    'select',
    { className: 'crucible-studio-paint-select', attributes: { 'aria-label': 'Stroke projection' }, dataset: { paintStrokeProjection: 'projection' } },
    ...PAINT_PROJECTIONS.map(mode => createElement(documentReference, 'option', { value: mode, textContent: PROJECTION_LABELS[mode] ?? capitalized(mode) })),
  );
  select.value = brushState.projection ?? '3d';
  select.addEventListener('change', () => {
    brushState.projection = select.value;
    onChange();
  });
  return createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-paint-row' },
    createElement(documentReference, 'span', { className: 'crucible-studio-paint-label', textContent: 'Project' }),
    select,
  );
}

/** The Blend, Mirror and Project rows, writing `brushState.blend`, `brushState.symmetry` and `brushState.projection`. */
export function buildStrokeModeRows({ documentReference, createElement, brushState, onChange = () => {} }) {
  return [
    buildBlendRow(createElement, documentReference, brushState, onChange),
    buildSymmetryRow(createElement, documentReference, brushState, onChange),
    buildProjectionRow(createElement, documentReference, brushState, onChange),
  ];
}
