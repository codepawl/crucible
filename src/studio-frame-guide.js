// The frame guide: the viewport shows the scene's output frame (Render ▸ Output) as a rectangle of the output's shape,
// centred with a margin, and widens its view so the whole frame fits inside it. The saved still is drawn without the
// guide at the output size, so what sits inside the rectangle is the picture that gets written.

/** Free space in CSS pixels between the frame and each edge of the viewport, wide enough to clear the floating tool rail. */
export const FRAME_GUIDE_MARGIN = 64;

/** The output frame laid in the viewport: the largest rectangle of the output's shape that fits inside the margin, centred. */
export function frameGuideRect(viewportWidth, viewportHeight, output, margin = FRAME_GUIDE_MARGIN) {
  const outputAspect = output.width / output.height;
  const roomWidth = Math.max(1, viewportWidth - 2 * margin);
  const roomHeight = Math.max(1, viewportHeight - 2 * margin);
  const fitsByHeight = roomWidth / roomHeight > outputAspect;
  const width = fitsByHeight ? roomHeight * outputAspect : roomWidth;
  const height = fitsByHeight ? roomHeight : roomWidth / outputAspect;
  return { left: (viewportWidth - width) / 2, top: (viewportHeight - height) / 2, width, height };
}

/** Lays the guide element over the rectangle, or hides it when the guide is off (`rect` null). */
export function placeFrameGuide(element, rect) {
  element.hidden = !rect;
  if (!rect) return;
  element.style.left = `${rect.left}px`;
  element.style.top = `${rect.top}px`;
  element.style.width = `${rect.width}px`;
  element.style.height = `${rect.height}px`;
}

/** The camera's frameFit for that rectangle: the lens at the output's shape, shrunk to the rectangle's share of the viewport. */
export function frameFitFor(viewportWidth, viewportHeight, output, margin = FRAME_GUIDE_MARGIN) {
  const rect = frameGuideRect(viewportWidth, viewportHeight, output, margin);
  return {
    aspect: output.width / output.height,
    scaleX: Math.min(1, rect.width / viewportWidth),
    scaleY: Math.min(1, rect.height / viewportHeight),
  };
}
