// Draws one still at the scene's output size instead of the viewport's. The canvas is given that size for the one draw,
// so the camera frames the output's shape, and then gets the viewport size back before the browser paints again.
// Heavy render and export formats (path tracer, OIDN, 16-bit PNG, multi-layer EXR, turntable, video, OBJ/STL) load
// lazily through studio-export-pipeline.js so Studio startup stays light.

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

async function loadExportPipeline() {
  return import('./studio-export-pipeline.js');
}

/** Lazily runs the path tracer (and OIDN denoiser with wavelet fallback) at the requested output dimensions. */
export async function capturePathTracedOutput(options) {
  const pipeline = await loadExportPipeline();
  return pipeline.capturePathTracedOutput(options);
}

/** Lazily captures a 16-bit PNG or multi-layer EXR from a float framebuffer readback. */
export async function captureFloatOutput(options) {
  const pipeline = await loadExportPipeline();
  return pipeline.captureFloatOutput(options);
}

/** Lazily captures a multi-angle turntable sequence and restores the camera afterward. */
export async function captureTurntableOutput(options) {
  const pipeline = await loadExportPipeline();
  return pipeline.captureTurntableOutput(options);
}

/** Reads top-to-bottom RGBA bytes from a rendered canvas (via a reusable 2D scratch canvas or WebGL readPixels). */
export function readCanvasRgba(canvas, renderer, documentReference, scratchHolder = {}) {
  const width = canvas.width;
  const height = canvas.height;
  if (!scratchHolder.canvas) scratchHolder.canvas = documentReference.createElement('canvas');
  scratchHolder.canvas.width = width;
  scratchHolder.canvas.height = height;
  const context2d = scratchHolder.canvas.getContext?.('2d', { willReadFrequently: true });
  if (context2d && typeof context2d.drawImage === 'function' && typeof context2d.getImageData === 'function') {
    context2d.drawImage(canvas, 0, 0, width, height);
    return { width, height, rgba: new Uint8Array(context2d.getImageData(0, 0, width, height).data) };
  }
  const gl = renderer?.context;
  if (gl && typeof gl.readPixels === 'function') {
    const flipped = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, flipped);
    const rgba = new Uint8Array(width * height * 4);
    const rowBytes = width * 4;
    for (let row = 0; row < height; row += 1) {
      rgba.set(flipped.subarray((height - 1 - row) * rowBytes, (height - row) * rowBytes), row * rowBytes);
    }
    return { width, height, rgba };
  }
  return { width, height, dataUrl: canvas.toDataURL('image/png') };
}

/** Lazily captures frames across a timeline span for MP4, WebM or GIF clip export. */
export async function captureVideoOutput(options) {
  const pipeline = await loadExportPipeline();
  return pipeline.captureVideoOutput(options);
}

/** Lazily exports scene parts to OBJ + MTL or binary STL. */
export async function exportMeshOutput(options) {
  const pipeline = await loadExportPipeline();
  return pipeline.exportMeshOutput(options);
}
