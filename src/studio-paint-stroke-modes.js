// The two stroke controls of the Paint tab (#3875): how a stroke's colour meets what is under it, and the axes of the
// part's own space it is mirrored across. The choices come from the library (paint-stroke-modes.js), and the brush state
// they write is read by strokeFromBrush (studio-paint-strokes.js) into the stroke record.
import { PAINT_BLEND_MODES, PAINT_SYMMETRY_AXES } from './paint-stroke-modes.js';

function capitalized(word) {
  return word[0].toUpperCase() + word.slice(1);
}

/** The brush state a fresh Paint tab starts with: normal blend and no mirror axes, which draws as strokes always did. */
export function defaultStrokeModes() {
  return { blend: 'normal', symmetry: [] };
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

/** The Blend row and the Mirror row, writing `brushState.blend` and `brushState.symmetry`. */
export function buildStrokeModeRows({ documentReference, createElement, brushState, onChange = () => {} }) {
  return [
    buildBlendRow(createElement, documentReference, brushState, onChange),
    buildSymmetryRow(createElement, documentReference, brushState, onChange),
  ];
}
