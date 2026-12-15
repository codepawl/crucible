// Lazy registration hook for complex solidify (mesh-solidify-complex.js), keeping core, mesh and agent-scene entries small
// until a Studio modifier or caller explicitly loads solidify in "complex" mode.

let complexRunner = null;

/** Install the complex solidify runner, or null to clear. */
export function registerSolidifyComplex(runner) {
  complexRunner = runner;
}

/** True when mesh-solidify-complex.js has loaded and registered its runner. */
export function solidifyComplexLoaded() {
  return complexRunner !== null;
}

/** Returns the registered complex solidify runner, or throws a hint naming loadSolidifyComplex(). */
export function requireSolidifyComplex() {
  if (complexRunner) return complexRunner;
  throw new Error('solidify mode "complex" loads on demand: await loadSolidifyComplex() before running it.');
}
