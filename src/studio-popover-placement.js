// Where a menu popover sits vertically so it never leaves the window. The menu's own height is unknown before it opens, so it
// is anchored by one edge and given the room that is left as its maximum height; a taller menu scrolls inside.
export const POPOVER_WINDOW_MARGIN = 8;
const POPOVER_BELOW_GAP = 14;
const POPOVER_BESIDE_FOOT_GAP = 8;
const POPOVER_LOWEST_START = 300;

export function placePopoverVertically({ anchorRect, beside, topOffset = 8, viewportHeight, margin = POPOVER_WINDOW_MARGIN }) {
  // A menu beside an anchor in the lower half hangs from the anchor's foot and grows upward.
  const opensUpward = beside && anchorRect.top > viewportHeight / 2;
  if (opensUpward) {
    const bottom = Math.max(margin, viewportHeight - anchorRect.bottom - POPOVER_BESIDE_FOOT_GAP);
    return { opensUpward, top: null, bottom, maxHeight: Math.max(0, viewportHeight - bottom - margin) };
  }
  const wantedTop = beside ? anchorRect.top - topOffset : anchorRect.bottom + POPOVER_BELOW_GAP;
  const top = Math.max(margin, Math.min(wantedTop, Math.max(margin, viewportHeight - POPOVER_LOWEST_START)));
  return { opensUpward, top, bottom: null, maxHeight: Math.max(0, viewportHeight - top - margin) };
}
