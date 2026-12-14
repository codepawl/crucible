// Slanted (italic-like) text: every glyph is sheared along x by its height above its own baseline.
export const TEXT_SLANT_LIMITS = Object.freeze([-1, 1]);

/** Validates `slant`: the x shift per unit of height (0.2 leans the letters right by about 11 degrees). Undefined means upright. */
export function checkedSlant(slant) {
  if (slant === undefined) return 0;
  const [minimum, maximum] = TEXT_SLANT_LIMITS;
  if (typeof slant !== 'number' || !Number.isFinite(slant) || slant < minimum || slant > maximum) {
    throw new RangeError(`slant must be a number from ${minimum} to ${maximum} (x shift per unit of height, 0.2 is a light italic), got ${JSON.stringify(slant)}.`);
  }
  return slant;
}

/** A copy of a glyph mesh with x moved by `slant * y`. Normals follow the inverse transpose so side walls stay square to the face. */
export function shearedGlyph(mesh, slant) {
  const positions = Float32Array.from(mesh.positions);
  const normals = Float32Array.from(mesh.normals);
  for (let index = 0; index < positions.length; index += 3) {
    positions[index] += slant * positions[index + 1];
    const normalX = normals[index];
    const normalY = normals[index + 1] - slant * normalX;
    const length = Math.hypot(normalX, normalY, normals[index + 2]) || 1;
    normals[index] = normalX / length;
    normals[index + 1] = normalY / length;
    normals[index + 2] /= length;
  }
  return { positions, normals, uvs: mesh.uvs, indices: mesh.indices };
}
