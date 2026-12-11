// Area lights as the closest standard light. KHR_lights_punctual has no area type, so each emitting area light becomes one
// spot light at its position that points along its normal. The area record goes to the light's extras so readPunctualLights
// can rebuild the area light.
//
// Power. The renderer's area light is a Lambert emitter whose intensity is the candela head on, I(theta) = intensity * cos(theta)
// over the front hemisphere, so its flux is the integral of I(theta) over the hemisphere: pi * intensity. A spot of candela S with
// a flat cone of half-angle alpha has flux S * 2 * pi * (1 - cos(alpha)). Both formulas are the ones the room bounce estimate uses
// (docs/lighting.md). With alpha = pi / 2 (the whole front hemisphere, the widest glTF allows), equal flux gives
//   S = pi * intensity / (2 * pi * (1 - cos(pi / 2))) = intensity / 2.
// The cone edge is hard (a sliver of fade, as the point and spot writer keeps), because the area light gives nothing past 90 degrees.
import { emittingAreaLights } from './area-light-portal.js';
import { lightDefinition, spotRotation } from './export-scene-extras.js';

/** Half-angle of the exported cone: the full front hemisphere. */
export const AREA_SPOT_OUTER_ANGLE = Math.PI / 2;
const EDGE_FADE_SHARE = 1e-6;

/** The candela of the spot that sends out the same total power as an area light of `intensity`. */
export function areaSpotIntensity(intensity, outerAngle = AREA_SPOT_OUTER_ANGLE) {
  return intensity * Math.PI / (2 * Math.PI * (1 - Math.cos(outerAngle)));
}

function areaLightEntry(light, index) {
  const label = `area light ${index}`;
  if (!Number.isFinite(light.width) || !Number.isFinite(light.height) || light.width <= 0 || light.height <= 0) {
    throw new RangeError(`GLB export ${label} needs a width and a height above 0, got ${light.width} by ${light.height}.`);
  }
  const definition = lightDefinition({ color: light.color, intensity: areaSpotIntensity(light.intensity ?? 1) }, 'spot', label);
  definition.spot = { innerConeAngle: AREA_SPOT_OUTER_ANGLE * (1 - EDGE_FADE_SHARE), outerConeAngle: AREA_SPOT_OUTER_ANGLE };
  definition.extras = { areaLight: { width: light.width, height: light.height, shape: light.shape ?? 'rect', ...(light.up ? { up: Array.from(light.up) } : {}) } };
  const translation = Array.from(light.position ?? []);
  if (translation.length !== 3 || !translation.every(Number.isFinite)) throw new RangeError(`GLB export ${label} position must be 3 finite numbers, got ${JSON.stringify(translation)}.`);
  return { definition, node: { name: label, translation, rotation: spotRotation(light.direction, label) } };
}

/** The `{ definition, node }` entries for the area lights that emit; a portal gives no light, so it has none. */
export function areaLightEntries(areaLights) {
  return emittingAreaLights(areaLights).map(areaLightEntry);
}
