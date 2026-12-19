// Links the shader code of parts before renderer.replaceParts takes them, without freezing the page. A world that streams in
// water or instanced parts would otherwise relink the main program inside replaceParts, once for each new feature, which
// blocks for seconds on a cold driver. Kept outside the renderer so the core bundle does not grow for pages that never stream.

import { backendFor } from './glaze-backend.js';
import { ProgramNotReady } from './gl-program.js';
import { shaderFeaturesOfParts } from './renderer.js';

const LINK_POLL_MILLISECONDS = 8;

/**
 * Resolves true when the program was ready without blocking, false past `timeoutMilliseconds` (it then links at once) or
 * on a renderer disposed while it waited.
 */
export async function prepareParts(renderer, parts, { timeoutMilliseconds = 6000 } = {}) {
  if (!Array.isArray(parts)) throw new TypeError(`prepareParts needs the array of parts you will pass to replaceParts, got ${parts === null ? 'null' : typeof parts}.`);
  await renderer.programsReady();
  if (renderer.disposed) return false;
  const features = [...shaderFeaturesOfParts(parts), ...(parts.length > 1 ? ['instanced'] : [])];
  const backend = backendFor(renderer);
  const deadline = performance.now() + timeoutMilliseconds;
  // While preparing, a program the driver has not finished throws ProgramNotReady instead of blocking, and stays started for the next try.
  backend.setPreparing(true);
  try {
    for (;;) {
      if (renderer.disposed) return false;
      try {
        renderer.requireFeatureNames(features);
        return true;
      } catch (error) {
        if (!(error instanceof ProgramNotReady)) throw error;
        while (!renderer.disposed && !backend.isProgramLinkComplete(error.program) && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, LINK_POLL_MILLISECONDS));
        if (renderer.disposed) return false;
        if (performance.now() >= deadline) break;
      }
    }
  } finally {
    backend.setPreparing(false);
  }
  renderer.requireFeatureNames(features);
  return false;
}
