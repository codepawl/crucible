// The sun as a KHR_lights_punctual directional light for exportGlb's `lights.directionalLights`.
// Kept out of export-scene-extras.js so the core bundle does not carry it; only the GLB export tool loads it.
import { quat } from 'gl-matrix';
import { normalized, requireFiniteList } from './export-scene-extras.js';

/**
 * `{ direction, color, intensity, angularRadius }` is the environment's lightDirection (toward the sun), keyColor, keyIntensity
 * and the optional sun half-angle. The light's node looks along -Z away from the sun. The brightest channel of color times
 * intensity becomes the glTF intensity and the color is scaled to 0 to 1, so reading the file back gives the same keyColor.
 * @returns {{ definition: object, node: object }} one entry of `lights.directionalLights`
 */
export function sunLight(sun) {
  const towardSun = normalized(requireFiniteList(sun.direction, 3, 'sun direction'), 'sun direction');
  const strength = requireFiniteList(sun.color ?? [1, 1, 1], 3, 'sun color').map(value => value * (sun.intensity ?? 1));
  if (strength.some(value => value < 0)) throw new RangeError('GLB export sun color times intensity cannot be negative. Pass keyColor and keyIntensity of 0 or more.');
  const intensity = Math.max(...strength);
  const color = intensity > 0 ? strength.map(value => value / intensity) : [1, 1, 1];
  const definition = { name: 'sun', type: 'directional', color, intensity };
  if (sun.angularRadius !== undefined) definition.extras = { sunAngularRadius: sun.angularRadius };
  return { definition, node: { name: 'sun', rotation: Array.from(quat.rotationTo(quat.create(), [0, 0, 1], towardSun)) } };
}
