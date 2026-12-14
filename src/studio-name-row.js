// The Properties header: the name field on its own full-width line, the four action buttons in one row of equal columns beneath it.
// Styles live in studio-property-panels-styles.js (`.crucible-studio-name-row`, `.crucible-studio-name-actions`).

/** True when the field's text is wider than the field, so the name shows cut with an ellipsis. */
export function nameIsCutShort(nameInput) {
  return nameInput.scrollWidth > nameInput.clientWidth;
}

export function createNameRow({ documentReference, createElement, tooltip, nameInput, actionButtons }) {
  // The full name is reachable in the Studio tooltip, and only when the field cuts it short.
  tooltip.describe(nameInput, () => (nameIsCutShort(nameInput) ? { name: nameInput.value } : null));
  const actions = createElement(documentReference, 'div', { className: 'crucible-studio-name-actions' }, ...actionButtons);
  return createElement(documentReference, 'div', { className: 'crucible-studio-name-row' }, nameInput, actions);
}
