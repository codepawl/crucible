// The checks every `curveId` field shares; small so the mesh and constraint validators can import it without the curve sampler.
import { invalidField } from './field-error.js';

export const MAX_CURVE_ID_POINTS = 64;
export const MAX_CURVE_ID_LENGTH = 128;
export const CURVE_ID_HINT = 'the ID of a node that draws a curve geometry, such as "curve"';

/** Throws when both ways to give a path are present, or when curveId is not an ID of at most 128 characters. */
export function checkOnePathSource({ curveId, inline, inlineName, label }) {
  if (curveId !== undefined && inline !== undefined) {
    throw invalidField(label, 'both curveId and ' + inlineName, `one of curveId (a curve node) or ${inlineName} (the points), not both`);
  }
  if (curveId !== undefined && (typeof curveId !== 'string' || curveId === '' || curveId.length > MAX_CURVE_ID_LENGTH)) {
    throw invalidField(`${label} curveId`, typeof curveId === 'string' ? `${curveId.length} characters` : curveId, `${CURVE_ID_HINT}, at most ${MAX_CURVE_ID_LENGTH} characters`);
  }
}
