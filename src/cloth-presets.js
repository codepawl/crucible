// Cloth options that sit beside the solver in cloth.js: named material presets, a rest length shrink and an inflation pressure.
// Everything here is deterministic and uses no random numbers.

export const CLOTH_SHRINK_RANGE = Object.freeze({ min: -0.5, max: 0.5 });
export const CLOTH_PRESSURE_RANGE = Object.freeze({ min: -100, max: 100 });

// stiffness and bend are 0 to 1, damping is 1/s and density is kg/m2 (the cloth "mass" option).
export const CLOTH_PRESETS = Object.freeze({
  silk: Object.freeze({ stiffness: 0.6, bend: 0.02, damping: 0.2, density: 0.06 }),
  cotton: Object.freeze({ stiffness: 0.8, bend: 0.1, damping: 0.3, density: 0.15 }),
  denim: Object.freeze({ stiffness: 0.95, bend: 0.3, damping: 0.5, density: 0.4 }),
  leather: Object.freeze({ stiffness: 0.98, bend: 0.5, damping: 0.8, density: 0.9 }),
  rubber: Object.freeze({ stiffness: 0.99, bend: 0.35, damping: 1.5, density: 1.2 }),
});

/** The options with the preset's values filled in for every field the caller left out; a field the caller set wins. */
export function withClothPreset(options) {
  if (options.preset === undefined) return options;
  if (!Object.hasOwn(CLOTH_PRESETS, options.preset)) {
    throw new RangeError(`Cloth preset must be one of ${Object.keys(CLOTH_PRESETS).join(', ')}; found ${JSON.stringify(options.preset)}.`);
  }
  const filled = { ...options };
  for (const [field, value] of Object.entries(CLOTH_PRESETS[options.preset])) {
    filled[field] ??= value;
  }
  return filled;
}

/** Checks a number against a range and returns it; the error names the option, the value and the range. */
export function checkRange(value, field, range) {
  if (!Number.isFinite(value) || value < range.min || value > range.max) {
    throw new RangeError(`Cloth ${field} must be a number from ${range.min} to ${range.max} (0 is off); found ${value}.`);
  }
  return value;
}

// Pushes every triangle along its normal with a force of `pressure` pascals times its area, shared by its three corners.
// The normal follows the counterclockwise winding, so a closed mesh wound outward inflates under a positive pressure.
export function applyInflation(state, pressure, areas, triangles, secondsPerSubstep, density, triangleNormal) {
  const { positions, velocities, particleCount } = state;
  const forces = state.windScratch;
  forces.fill(0);
  const normal = [0, 0, 0];
  for (let corner = 0; corner < triangles.length; corner += 3) {
    const doubleArea = triangleNormal(positions, triangles[corner], triangles[corner + 1], triangles[corner + 2], normal);
    if (doubleArea === 0) continue;
    const share = pressure * doubleArea / 2 / 3;
    for (let side = 0; side < 3; side++) {
      for (let axis = 0; axis < 3; axis++) {
        forces[triangles[corner + side] * 3 + axis] += share * normal[axis];
      }
    }
  }
  for (let particle = 0; particle < particleCount; particle++) {
    const mass = Math.max(areas[particle], 1e-9) * density;
    for (let axis = 0; axis < 3; axis++) {
      velocities[particle * 3 + axis] += forces[particle * 3 + axis] / mass * secondsPerSubstep;
    }
  }
}
