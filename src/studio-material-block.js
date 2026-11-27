// The Material block of the stack tab: the object's material in the same collapsible form as a modifier block.
// `body` is the existing material editor (swatches, face materials, the material list and its fields); it is moved in, not rebuilt.
// The block is not a modifier: it has no grip, switch or delete (an empty spacer keeps its title in line with theirs), and the stack tab always draws it first.

/** Builds the block. `container` goes first in the stack tab; `showOpen(false)` folds it. */
export function createMaterialBlock({ documentReference, builders, body }) {
  const { createElement, createIcon } = builders;
  const titleButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-modifier-title',
    attributes: { 'aria-expanded': 'true' },
  }, createIcon(documentReference, 'chevron'), createIcon(documentReference, 'material'), createElement(documentReference, 'span', { textContent: 'Material' }));
  const head = createElement(documentReference, 'div', { className: 'crucible-studio-modifier-head' }, createElement(documentReference, 'span', { className: 'crucible-studio-modifier-grip-spacer', attributes: { 'aria-hidden': 'true' } }), titleButton);
  const container = createElement(documentReference, 'div', {
    className: 'crucible-studio-material-block',
    dataset: { block: 'material', open: 'true' },
  }, head, body);

  function showOpen(open) {
    container.dataset.open = open ? 'true' : 'false';
    titleButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    body.hidden = !open;
  }
  titleButton.addEventListener('click', () => showOpen(container.dataset.open !== 'true'));

  return { container, showOpen };
}
