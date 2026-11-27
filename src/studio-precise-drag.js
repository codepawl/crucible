// Shift held during a move, turn or scale makes the pointer count a tenth as far, from where Shift went down, so an
// object can be placed finely without snapping. Letting go goes back to full speed without a jump.
export const PRECISE_DRAG_FACTOR = 0.1;

/** Follows the real pointer and returns the point the drag should use: slowed while precise is true. */
export function createPrecisePointer(startX, startY) {
  let realX = startX;
  let realY = startY;
  let dragX = startX;
  let dragY = startY;
  return Object.freeze({
    follow(pointerX, pointerY, precise) {
      const factor = precise ? PRECISE_DRAG_FACTOR : 1;
      dragX += (pointerX - realX) * factor;
      dragY += (pointerY - realY) * factor;
      realX = pointerX;
      realY = pointerY;
      return { x: dragX, y: dragY };
    },
  });
}
