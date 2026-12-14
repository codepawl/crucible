// Closed test shapes with integer coordinates, so a digest of an edit on them is the same on every machine.

function faceSetMesh(createMeshData, faceCorners) {
  const keyToIndex = new Map();
  const positions = [];
  const offsets = [0];
  const corners = [];
  for (const face of faceCorners) {
    for (const point of face) {
      const key = point.join(',');
      if (!keyToIndex.has(key)) {
        keyToIndex.set(key, positions.length / 3);
        positions.push(...point);
      }
      corners.push(keyToIndex.get(key));
    }
    offsets.push(corners.length);
  }
  return createMeshData({ positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(offsets), cornerVertices: Uint32Array.from(corners) });
}

/** A cube 4 wide from the origin, every face cut into divisions x divisions quads, wound outward. */
export function cubeMesh(createMeshData, divisions = 1) {
  const step = 4 / divisions;
  const faces = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const high of [false, true]) {
      const uAxis = (axis + 1) % 3;
      const vAxis = (axis + 2) % 3;
      for (let row = 0; row < divisions; row++) {
        for (let column = 0; column < divisions; column++) {
          const corner = (du, dv) => {
            const point = [0, 0, 0];
            point[axis] = high ? 4 : 0;
            point[uAxis] = (column + du) * step;
            point[vAxis] = (row + dv) * step;
            return point;
          };
          const quad = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
          faces.push(high ? quad : quad.reverse());
        }
      }
    }
  }
  return faceSetMesh(createMeshData, faces);
}

const HEXAGON = [[4, 0], [2, 4], [-2, 4], [-4, 0], [-2, -4], [2, -4]];

/** A prism over a hexagon with integer corners, 2 high: the top cap is face 0, the bottom cap face 1, then six sides. */
export function prismMesh(createMeshData) {
  const top = HEXAGON.map(([x, y]) => [x, y, 2]);
  const bottom = HEXAGON.map(([x, y]) => [x, y, 0]);
  const faces = [top, [...bottom].reverse()];
  for (let side = 0; side < HEXAGON.length; side++) {
    const next = (side + 1) % HEXAGON.length;
    faces.push([bottom[side], bottom[next], top[next], top[side]]);
  }
  return faceSetMesh(createMeshData, faces);
}
