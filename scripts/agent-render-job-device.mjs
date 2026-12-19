// Which device draws a render job (epic #4350 step 6). A job picks it once, before its first frame, so a video never changes device
// halfway: the frames of one clip then come from one renderer. `auto` lets the preview page use WebGPU when its support check
// passes, and a job that needs something only the WebGL2 renderer has asks for WebGL2 and says why.
import { filmStageChangesFrame } from '../src/film-timeline.js';

/** Why the job's settings alone need WebGL2, or null. */
export function settingsNeedWebGl2({ settings, highPrecision }) {
  if (settings.transparent) return 'a transparent job grades its alpha on WebGL2';
  if (highPrecision || settings.mattes) return 'float output and mattes read the frame from WebGL2';
  if (settings.passes?.length > 0) return 'render passes draw on WebGL2';
  if (settings.loop) return 'the loop meter reads each frame through a 2D canvas on WebGL2';
  return null;
}

/**
 * Why one timeline frame needs WebGL2, or null. A shot with its own look or hidden nodes needs the stage that only the WebGL2 renderer
 * has, and a dip, a crossfade and overlays are composited over a WebGL2 canvas.
 */
export function timelineFrameNeedsWebGl2(sample) {
  if (!sample) return null;
  if (filmStageChangesFrame(sample.stage)) return 'a timeline shot with its own look or hidden nodes draws on WebGL2';
  if (sample.brightness < 1) return 'a dip through black draws on WebGL2';
  if (sample.dipColor) return 'a dip through a colour draws on WebGL2';
  if (sample.blend) return 'a crossfade draws on WebGL2';
  if (sample.overlays?.length > 0) return 'frame overlays draw on WebGL2';
  return null;
}

/**
 * The renderer a job asks the preview page for: `previewRenderer` (what the server runs with) unless something in the job needs
 * WebGL2. `timelineSamples` yields each frame's timeline sample, so the check sees the whole clip before it draws.
 * Returns `{ renderer, reason }`; `reason` says why a job that could have used WebGPU did not.
 */
export function chooseJobRenderer({ previewRenderer, settings, highPrecision, timelineSamples = [] }) {
  if (previewRenderer !== 'auto') return { renderer: previewRenderer };
  const reason = settingsNeedWebGl2({ settings, highPrecision });
  if (reason) return { renderer: 'webgl2', reason };
  for (const sample of timelineSamples) {
    const frameReason = timelineFrameNeedsWebGl2(sample);
    if (frameReason) return { renderer: 'webgl2', reason: frameReason };
  }
  return { renderer: 'auto' };
}
