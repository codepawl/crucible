// Texel density of UV islands: how many texture pixels cover one model unit of surface (the mesh's own coordinates, before any node scale).
// Pure functions over a polygon mesh with corner UVs; nothing here touches the scene.
export const DEFAULT_TEXTURE_SIZE = 1024;

function requireTextureSize(textureSize) {
  if (!Number.isFinite(textureSize) || textureSize <= 0) {
    throw new RangeError(`textureSize must be a positive number of pixels, such as 1024. Got ${String(textureSize)}.`);
  }
}

function triangleAreas(mesh, face) {
  const uv = mesh.attributes.corner.uv.data;
  const positions = mesh.positions;
  const start = mesh.faceOffsets[face];
  const end = mesh.faceOffsets[face + 1];
  let uvArea = 0;
  let surfaceArea = 0;
  const point = corner => mesh.cornerVertices[corner] * 3;
  for (let corner = start + 1; corner < end - 1; corner += 1) {
    const apex = point(start);
    const second = point(corner);
    const third = point(corner + 1);
    const abx = positions[second] - positions[apex];
    const aby = positions[second + 1] - positions[apex + 1];
    const abz = positions[second + 2] - positions[apex + 2];
    const acx = positions[third] - positions[apex];
    const acy = positions[third + 1] - positions[apex + 1];
    const acz = positions[third + 2] - positions[apex + 2];
    const crossX = aby * acz - abz * acy;
    const crossY = abz * acx - abx * acz;
    const crossZ = abx * acy - aby * acx;
    surfaceArea += 0.5 * Math.hypot(crossX, crossY, crossZ);
    const du1 = uv[corner * 2] - uv[start * 2];
    const dv1 = uv[corner * 2 + 1] - uv[start * 2 + 1];
    const du2 = uv[(corner + 1) * 2] - uv[start * 2];
    const dv2 = uv[(corner + 1) * 2 + 1] - uv[start * 2 + 1];
    uvArea += Math.abs(0.5 * (du1 * dv2 - du2 * dv1));
  }
  return { uvArea, surfaceArea };
}

/** Texels per model unit over `faces`: sqrt(UV area * textureSize^2 / surface area). Returns 0 for a face set with no surface area. */
export function texelDensityOfFaces(mesh, faces, textureSize = DEFAULT_TEXTURE_SIZE) {
  requireTextureSize(textureSize);
  if (!mesh?.attributes?.corner?.uv?.data) {
    throw new TypeError('texelDensityOfFaces needs a mesh with corner UVs. Unwrap or project the mesh first.');
  }
  let uvArea = 0;
  let surfaceArea = 0;
  for (const face of faces) {
    const areas = triangleAreas(mesh, face);
    uvArea += areas.uvArea;
    surfaceArea += areas.surfaceArea;
  }
  if (surfaceArea <= 0) return 0;
  return Math.sqrt((uvArea * textureSize * textureSize) / surfaceArea);
}
