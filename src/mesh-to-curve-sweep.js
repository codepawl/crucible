import { registerToCurveSweep } from './mesh-to-curve-modifier.js';
import { curveSet } from './modeling.js';

// Loads on demand (agent-scene-modules.js, marker "op":"to_curve") so the mesh entry does not carry the curve sweep.
registerToCurveSweep(curveSet);
