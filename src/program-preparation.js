// The wait shared by CrucibleRenderer.prepareFrame and prepareParts, kept out of renderer.js so the renderer does not grow.

import { backendFor } from './glaze-backend.js';
import { ProgramNotReady } from './gl-program.js';

// Runs `attempt` while the context is being prepared: each program it meets that the driver has not finished stops it
// (ProgramNotReady), the driver's thread keeps building while this waits in short timers, then it runs again. Past the
// deadline it runs once more outside preparing, which links what is left in one block.
export async function retryUntilLinked(renderer, attempt, timeoutMilliseconds) {
  const backend = backendFor(renderer);
  const deadline = performance.now() + timeoutMilliseconds;
  backend.setPreparing(true);
  try {
    for (;;) {
      // dispose() may have run during any wait below: its programs are deleted and a draw would leak and raise GL errors.
      if (renderer.disposed) return false;
      try {
        attempt();
        return true;
      } catch (error) {
        if (!(error instanceof ProgramNotReady)) throw error;
        while (!renderer.disposed && !backend.isProgramLinkComplete(error.program) && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 8));
        if (renderer.disposed) return false;
        if (performance.now() >= deadline) break;
      }
    }
  } finally {
    backend.setPreparing(false);
  }
  attempt();
  return false;
}
