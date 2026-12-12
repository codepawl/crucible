import { MATERIAL_SLOT_ATTRIBUTE } from './mesh-operations.js';

// Extra rules for which triangle pairs tris to quads may join: a limit on how crooked the quad is and three
// "do not join across" switches. All are off by default, so the plain call joins exactly what it always did.

export const JOIN_COMPARE_NAMES = Object.freeze(['compareSeam', 'compareSharp', 'compareMaterial']);

/** Read shapeAngle (degrees, 0 to 180, default 180) and the compare switches, naming a bad value. */
export function readJoinOptions(options) {
  const { shapeAngle = 180 } = options;
  if (typeof shapeAngle !== 'number' || !(shapeAngle >= 0 && shapeAngle <= 180)) {
    throw new RangeError(`tris to quads shapeAngle is ${JSON.stringify(shapeAngle)}; pass degrees from 0 to 180 (180 allows any convex quad).`);
  }
  const flags = { shapeAngle };
  for (const name of JOIN_COMPARE_NAMES) {
    const value = options[name];
    if (value !== undefined && typeof value !== 'boolean') {
      throw new TypeError(`tris to quads ${name} is ${JSON.stringify(value)}; pass true or false (default false).`);
    }
    flags[name] = value ?? false;
  }
  return flags;
}

/** Names of the compare switches that keep the two triangles apart: a seam or sharp shared edge, or two material slots. */
export function joinBlockers(mesh, edge, faceA, faceB, flags) {
  const names = [];
  if (flags.compareSeam && mesh.attributes.edge.seam?.data[edge]) names.push('compareSeam');
  if (flags.compareSharp && mesh.attributes.edge.sharp?.data[edge]) names.push('compareSharp');
  const slots = flags.compareMaterial ? mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]?.data : undefined;
  if (slots && slots[faceA] !== slots[faceB]) names.push('compareMaterial');
  return names;
}
