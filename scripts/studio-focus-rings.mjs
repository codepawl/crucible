// The focus ring check of the Studio layout audit. It focuses every visible control of an open Studio page and reports a
// ring that is drawn wrong:
//   clipped       the ring runs past the edge of a scrolling or clipping box, so part of it is cut off; pull it inside
//                 with a negative outline-offset, or give the box room
//   part of row   the ring goes round one control that fills most of a rounded row while the row holds other controls on
//                 the same line; draw it on the row instead (`row:has(> control:focus-visible)`), on the row's own corners
//   no ring       the focused control shows no outline and no focus bar of its own

// Runs in the page: what is wrong with the ring of the focused element, or null.
async function inspectFocusedRing() {
  const active = document.activeElement;
  if (!active || active === document.body) return null;
  const describe = element => {
    const label = element.getAttribute('aria-label') || element.textContent.trim().slice(0, 30);
    return `${element.tagName.toLowerCase()}.${[...element.classList].join('.')} "${label}"`;
  };
  const hasOutline = element => {
    const style = getComputedStyle(element);
    return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
  };
  // A control may mark focus with a bar of its own drawn by ::after (the panel grips do). The bar fades in, and a slow
  // machine can still be on the fade's first frame after any fixed wait, so finish the fade and read its end state.
  // Reading the style first starts the fade, so getAnimations sees it.
  if (getComputedStyle(active, '::after').content !== 'none') {
    for (const animation of active.getAnimations({ subtree: true })) animation.finish();
  }
  const afterMark = getComputedStyle(active, '::after');
  if (!hasOutline(active) && afterMark.content !== 'none' && parseFloat(afterMark.opacity) > 0) return null;
  let ringOwner = active;
  while (ringOwner && !hasOutline(ringOwner)) ringOwner = ringOwner.parentElement;
  if (!ringOwner) return { element: describe(active), problem: 'no ring' };
  const style = getComputedStyle(ringOwner);
  const reach = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
  const box = ringOwner.getBoundingClientRect();
  const ring = { left: box.left - reach, top: box.top - reach, right: box.right + reach, bottom: box.bottom + reach };
  const clippingAncestors = [];
  for (let ancestor = ringOwner.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const ancestorStyle = getComputedStyle(ancestor);
    if (ancestorStyle.overflowX !== 'visible' || ancestorStyle.overflowY !== 'visible') clippingAncestors.push(ancestor);
  }
  const isInside = (inner, outer) => inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;
  // A ring cut because the control itself is scrolled partly out of view is not a styling fault.
  const controlFullyShown = clippingAncestors.every(ancestor => isInside(box, ancestor.getBoundingClientRect()));
  for (const ancestor of controlFullyShown ? clippingAncestors : []) {
    const clip = ancestor.getBoundingClientRect();
    const tolerance = 0.5;
    const cutSides = [
      ring.left < clip.left - tolerance && 'left',
      ring.right > clip.right + tolerance && 'right',
      ring.top < clip.top - tolerance && 'top',
      ring.bottom > clip.bottom + tolerance && 'bottom',
    ].filter(Boolean);
    if (cutSides.length > 0) {
      return { element: describe(active), problem: `clipped on the ${cutSides.join(', ')} by ${describe(ancestor)}` };
    }
  }
  const row = ringOwner === active ? active.parentElement : null;
  if (!row) return null;
  const rowBox = row.getBoundingClientRect();
  const sharesTheLine = child => {
    const childBox = child.getBoundingClientRect();
    return childBox.width > 0 && childBox.top < box.bottom && childBox.bottom > box.top;
  };
  const otherControls = [...row.children].filter(child => child !== active && child.matches('button, input, select, [tabindex]') && sharesTheLine(child));
  const fillsMostOfRow = box.width >= rowBox.width * 0.6 && box.width < rowBox.width - 4;
  const rowIsRounded = parseFloat(getComputedStyle(row).borderTopLeftRadius) > 0;
  if (fillsMostOfRow && rowIsRounded && otherControls.length > 0) {
    return { element: describe(active), problem: `part of row: ring the row ${describe(row)} instead` };
  }
  return null;
}

const FOCUSABLE_SELECTOR = 'button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Focuses each visible control of the open Studio page and returns the rings drawn wrong, one entry per control and
 * problem. The canvas keeps Tab for itself, so the controls are focused from script, each after a key press: that is
 * how the browser decides focus came from the keyboard and shows the ring.
 */
export async function probeFocusRings(page) {
  await page.evaluate(() => {
    const studio = window.__studioPage;
    const firstNode = studio?.exportRecipe().nodes[0];
    if (firstNode) studio.controller.selectNode(firstNode.id);
  });
  await page.evaluate(`window.__inspectFocusedRing = ${inspectFocusedRing.toString()}`);
  const controlCount = await page.evaluate(selector => {
    window.__focusTargets = [...document.querySelectorAll(selector)]
      .filter(element => !element.disabled && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden');
    return window.__focusTargets.length;
  }, FOCUSABLE_SELECTOR);
  const problems = new Map();
  for (let index = 0; index < controlCount; index += 1) {
    await page.keyboard.press('Shift');
    const finding = await page.evaluate(targetIndex => {
      window.__focusTargets[targetIndex].focus();
      return window.__inspectFocusedRing();
    }, index);
    if (finding) problems.set(`${finding.element}: ${finding.problem}`, finding);
  }
  return { controlCount, problems: [...problems.keys()] };
}
