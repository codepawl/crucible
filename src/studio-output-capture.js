// Draws one still at the scene's output size instead of the viewport's. The canvas is given that size for the one draw,
// so the camera frames the output's shape, and then gets the viewport size back before the browser paints again.

/**
 * Runs `draw` with the canvas sized to `output` pixels and returns what it returns. The renderer may plan a smaller
 * frame when the device cannot hold the full one; the canvas then says the size it really drew.
 */
export function drawAtOutputSize({ canvas, controller, renderer, output, draw }) {
  const pixelRatio = renderer.pixelRatio || 1;
  const viewportWidth = controller.viewportWidth;
  const viewportHeight = controller.viewportHeight;
  const savedWidth = canvas.style.width;
  const savedHeight = canvas.style.height;
  const cssWidth = output.width / pixelRatio;
  const cssHeight = output.height / pixelRatio;
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  controller.setViewportSize(cssWidth, cssHeight);
  renderer.resize();
  try {
    // The frame guide is a viewport aid: the still is the output frame itself, edge to edge.
    return controller.withoutFrameGuide ? controller.withoutFrameGuide(draw) : draw();
  } finally {
    canvas.style.width = savedWidth;
    canvas.style.height = savedHeight;
    controller.setViewportSize(viewportWidth, viewportHeight);
    renderer.resize();
  }
}
