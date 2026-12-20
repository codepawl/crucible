// Re-exports the standalone image header reader so published bin/ CLIs and src/ share one implementation.
export { readImageDimensions, imageLimitProblem } from '../bin/crucible-image-header.mjs';
