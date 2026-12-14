import { finiteFloat, geometry, integer, periodicAngle, primitiveBudget, surface } from './geometry.js';

function positiveFloat(value, name, example) {
  finiteFloat(value, name);
  if (value <= 0 || Math.fround(value) <= 0) {
    throw new RangeError(`${name} must be a positive finite Float32 value, such as ${example}.`);
  }
}

function normalizeAndPushNormal(normals, x, y, z) {
  const length = Math.hypot(x, y, z);
  normals.push(x / length, y / length, z / length);
}

// A capsule oriented along Y (y in [-height/2, +height/2]) with hemisphere caps of `radius`.
// When height === 2 * radius, the zero-height barrel is omitted so both hemispheres share one equator ring.
export function capsule(radius = 0.25, height = 1, segments = 32, rings = 8) {
  positiveFloat(radius, 'radius', 0.25);
  finiteFloat(height, 'height');
  if (height < 2 * radius) {
    throw new RangeError(`Capsule height (${height}) must be at least 2 * radius (${2 * radius}).`);
  }
  integer(segments, 3, 2048, 'segments');
  integer(rings, 2, 512, 'rings');
  const halfHeight = height / 2;
  const hasBarrel = height > 2 * radius && Math.fround(halfHeight) > Math.fround(radius);
  const halfBarrel = hasBarrel ? (height - 2 * radius) / 2 : 0;
  const totalRows = hasBarrel ? 2 * rings + 1 : 2 * rings;
  primitiveBudget((segments + 1) * (totalRows + 1));

  const hemisphereArc = (Math.PI / 2) * radius;
  const totalArc = 2 * hemisphereArc + 2 * halfBarrel;
  const profile = [];
  for (let index = 0; index <= rings; index++) {
    const fraction = index / rings;
    const phi = fraction * (Math.PI / 2);
    const sinPhi = index === 0 ? 0 : index === rings ? 1 : Math.sin(phi);
    const cosPhi = index === 0 ? 1 : index === rings ? 0 : Math.cos(phi);
    profile.push({
      y: halfBarrel + radius * cosPhi,
      radial: radius * sinPhi,
      normalY: cosPhi,
      normalRadial: sinPhi,
      v: (fraction * hemisphereArc) / totalArc,
    });
  }
  const bottomStart = hasBarrel ? 0 : 1;
  const bottomBaseArc = hemisphereArc + 2 * halfBarrel;
  for (let index = bottomStart; index <= rings; index++) {
    const fraction = index / rings;
    const phi = Math.PI / 2 + fraction * (Math.PI / 2);
    const sinPhi = index === 0 ? 1 : index === rings ? 0 : Math.sin(phi);
    const cosPhi = index === 0 ? 0 : index === rings ? -1 : Math.cos(phi);
    profile.push({
      y: -halfBarrel + radius * cosPhi,
      radial: radius * sinPhi,
      normalY: cosPhi,
      normalRadial: sinPhi,
      v: index === rings ? 1 : (bottomBaseArc + fraction * hemisphereArc) / totalArc,
    });
  }

  const positions = [];
  const normals = [];
  const uvs = [];
  const columns = segments + 1;
  for (let row = 0; row <= totalRows; row++) {
    const ring = profile[row];
    const isPole = row === 0 || row === totalRows;
    for (let column = 0; column <= segments; column++) {
      const angle = periodicAngle(column / segments);
      const cosAngle = Math.cos(angle);
      const sinAngle = Math.sin(angle);
      if (isPole) {
        positions.push(0, row === 0 ? halfHeight : -halfHeight, 0);
        normals.push(0, row === 0 ? 1 : -1, 0);
      } else {
        positions.push(ring.radial * cosAngle, ring.y, ring.radial * sinAngle);
        normalizeAndPushNormal(normals, ring.normalRadial * cosAngle, ring.normalY, ring.normalRadial * sinAngle);
      }
      uvs.push(1 - column / segments, ring.v);
    }
  }

  const indices = [];
  for (let row = 0; row < totalRows; row++) {
    for (let column = 0; column < segments; column++) {
      const first = row * columns + column;
      const below = first + columns;
      if (row > 0) {
        indices.push(first, first + 1, below);
      }
      if (row < totalRows - 1) {
        indices.push(first + 1, below + 1, below);
      }
    }
  }
  return { ...geometry(positions, normals, indices), uvs: new Float32Array(uvs) };
}

// A flat rectangular sheet in XZ at y = 0 facing +Y, with UVs [0..1] across width (X) and depth (Z).
export function plane(width = 1, depth = 1, segments = 1) {
  positiveFloat(width, 'width', 1);
  positiveFloat(depth, 'depth', 1);
  integer(segments, 1, 64, 'segments');
  primitiveBudget((segments + 1) * (segments + 1));

  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const columns = segments + 1;
  for (let row = 0; row <= segments; row++) {
    const down = row / segments;
    const z = (down - 0.5) * depth;
    for (let column = 0; column <= segments; column++) {
      const across = column / segments;
      const x = (across - 0.5) * width;
      positions.push(x, 0, z);
      normals.push(0, 1, 0);
      uvs.push(across, down);
    }
  }
  for (let row = 0; row < segments; row++) {
    for (let column = 0; column < segments; column++) {
      const first = row * columns + column;
      const below = first + columns;
      indices.push(first, below, first + 1);
      indices.push(first + 1, below, below + 1);
    }
  }
  return { ...geometry(positions, normals, indices), uvs: new Float32Array(uvs) };
}

function buildBoxAxisCoordinates(halfSize, bevel, subdivisions, splitFlatFaces) {
  if (bevel === 0) {
    const spans = splitFlatFaces ? subdivisions : 1;
    const coordinates = [];
    for (let index = 0; index <= spans; index++) {
      coordinates.push((index / spans - 0.5) * 2 * halfSize);
    }
    return coordinates;
  }
  const coreExtent = halfSize - bevel;
  const coordinates = [];
  for (let index = 0; index <= subdivisions; index++) {
    const angle = (1 - index / subdivisions) * (Math.PI / 4);
    coordinates.push(-coreExtent - bevel * Math.tan(angle));
  }
  if (coreExtent > 0) {
    coordinates.push(coreExtent);
  }
  for (let index = 1; index <= subdivisions; index++) {
    const angle = (index / subdivisions) * (Math.PI / 4);
    coordinates.push(coreExtent + bevel * Math.tan(angle));
  }
  return coordinates;
}

// A meter-sized box centered at the origin with isotropic meter bevels (distinct from unit v1 box()).
export function sizedBox(width = 1, height = 1, depth = 1, bevel = 0, subdivisions = 6, splitFlatFaces = false) {
  positiveFloat(width, 'width', 1);
  positiveFloat(height, 'height', 1);
  positiveFloat(depth, 'depth', 1);
  finiteFloat(bevel, 'bevel');
  const halfSizes = [width / 2, height / 2, depth / 2];
  const minimumHalf = Math.min(...halfSizes);
  const maximumHalf = Math.max(...halfSizes);
  if (bevel < 0 || bevel > minimumHalf || (bevel > 0 && (bevel < 1e-16 || maximumHalf - bevel === maximumHalf))) {
    throw new RangeError(`Box bevel must be 0 or from max(1e-16, float64 precision floor) to ${minimumHalf} (half the shortest side).`);
  }
  integer(subdivisions, 1, 128, 'subdivisions');

  const axisCoordinates = halfSizes.map(halfSize => buildBoxAxisCoordinates(halfSize, bevel, subdivisions, splitFlatFaces));
  const vertexEstimate = 2 * (
    axisCoordinates[1].length * axisCoordinates[2].length
    + axisCoordinates[2].length * axisCoordinates[0].length
    + axisCoordinates[0].length * axisCoordinates[1].length
  );
  primitiveBudget(vertexEstimate);

  const coreHalf = halfSizes.map(halfSize => halfSize - bevel);
  const positions = [];
  const normals = [];
  const indices = [];

  for (let face = 0; face < 6; face++) {
    const axis = Math.floor(face / 2);
    const sign = face % 2 === 0 ? -1 : 1;
    const horizontalAxis = (axis + 1) % 3;
    const verticalAxis = (axis + 2) % 3;
    const horizontalCoords = axisCoordinates[horizontalAxis];
    const verticalCoords = axisCoordinates[verticalAxis];
    const horizontalSegments = horizontalCoords.length - 1;
    const verticalSegments = verticalCoords.length - 1;

    const mesh = surface(horizontalSegments, verticalSegments, (horizontal, vertical) => {
      const point = [0, 0, 0];
      point[axis] = sign * halfSizes[axis];
      point[horizontalAxis] = horizontalCoords[Math.round(horizontal * horizontalSegments)];
      point[verticalAxis] = verticalCoords[Math.round(vertical * verticalSegments)];
      if (bevel === 0) {
        const normal = [0, 0, 0];
        normal[axis] = sign;
        return { position: point, normal };
      }
      const core = [
        Math.max(-coreHalf[0], Math.min(coreHalf[0], point[0])),
        Math.max(-coreHalf[1], Math.min(coreHalf[1], point[1])),
        Math.max(-coreHalf[2], Math.min(coreHalf[2], point[2])),
      ];
      const offsetX = point[0] - core[0];
      const offsetY = point[1] - core[1];
      const offsetZ = point[2] - core[2];
      const length = Math.hypot(offsetX, offsetY, offsetZ);
      const normalX = offsetX / length;
      const normalY = offsetY / length;
      const normalZ = offsetZ / length;
      return {
        position: [core[0] + normalX * bevel, core[1] + normalY * bevel, core[2] + normalZ * bevel],
        normal: [normalX, normalY, normalZ],
      };
    });
    const base = positions.length / 3;
    positions.push(...mesh.positions);
    normals.push(...mesh.normals);
    for (let index = 0; index < mesh.indices.length; index++) {
      indices.push(mesh.indices[index] + base);
    }
  }
  return geometry(positions, normals, indices);
}

// A meter-sized cylinder along Y with isotropic meter bevels (distinct from unit-radius v1 cylinder()).
export function sizedCylinder(radius = 0.5, height = 1, segments = 64, bevel = 0, bevelSegments = 6) {
  positiveFloat(radius, 'radius', 0.5);
  positiveFloat(height, 'height', 1);
  integer(segments, 3, 2048, 'segments');
  finiteFloat(bevel, 'bevel');
  const halfHeight = height / 2;
  const maximumBevel = Math.min(radius, halfHeight);
  if (bevel < 0 || bevel > maximumBevel || (bevel > 0 && Math.fround(bevel) === 0)) {
    throw new RangeError(`Cylinder bevel must be within 0 and ${maximumBevel} without Float32 underflow.`);
  }
  integer(bevelSegments, 1, 128, 'bevelSegments');

  const capRadius = radius - bevel;
  const hasCaps = bevel === 0 || Math.fround(capRadius) > 0;
  const hasMiddleWall = bevel > 0 && Math.fround(halfHeight - bevel) > 0;
  const wallRingCount = bevel === 0 ? 2 : (hasMiddleWall ? 2 * bevelSegments + 2 : 2 * bevelSegments + 1);
  primitiveBudget((segments + 1) * wallRingCount + (hasCaps ? 2 * (segments + 2) : 0));

  const profile = [];
  if (bevel === 0) {
    profile.push({ radius, y: -halfHeight, radialNormal: 1, verticalNormal: 0 });
    profile.push({ radius, y: halfHeight, radialNormal: 1, verticalNormal: 0 });
  } else {
    for (let index = 0; index <= bevelSegments; index++) {
      const angle = -Math.PI / 2 + (index / bevelSegments) * (Math.PI / 2);
      const cosAngle = index === 0 ? 0 : index === bevelSegments ? 1 : Math.cos(angle);
      const sinAngle = index === 0 ? -1 : index === bevelSegments ? 0 : Math.sin(angle);
      profile.push({
        radius: Math.max(0, capRadius + bevel * cosAngle),
        y: -halfHeight + bevel + bevel * sinAngle,
        radialNormal: cosAngle,
        verticalNormal: sinAngle,
      });
    }
    const topStart = hasMiddleWall ? 0 : 1;
    for (let index = topStart; index <= bevelSegments; index++) {
      const angle = (index / bevelSegments) * (Math.PI / 2);
      const cosAngle = index === 0 ? 1 : index === bevelSegments ? 0 : Math.cos(angle);
      const sinAngle = index === 0 ? 0 : index === bevelSegments ? 1 : Math.sin(angle);
      profile.push({
        radius: Math.max(0, capRadius + bevel * cosAngle),
        y: halfHeight - bevel + bevel * sinAngle,
        radialNormal: cosAngle,
        verticalNormal: sinAngle,
      });
    }
  }

  const positions = [];
  const normals = [];
  const indices = [];
  const columns = segments + 1;
  const wallRows = profile.length - 1;
  for (let row = 0; row <= wallRows; row++) {
    const ring = profile[row];
    for (let column = 0; column <= segments; column++) {
      const angle = periodicAngle(column / segments);
      const cosAngle = Math.cos(angle);
      const sinAngle = Math.sin(angle);
      positions.push(ring.radius * cosAngle, ring.y, ring.radius * sinAngle);
      normalizeAndPushNormal(normals, ring.radialNormal * cosAngle, ring.verticalNormal, ring.radialNormal * sinAngle);
    }
  }
  for (let row = 0; row < wallRows; row++) {
    const bottomDegenerate = row === 0 && !hasCaps;
    const topDegenerate = row === wallRows - 1 && !hasCaps;
    for (let column = 0; column < segments; column++) {
      const first = row * columns + column;
      const above = first + columns;
      // Profile runs from -Y to +Y, so outward CCW winding uses (first, above, first + 1) and (first + 1, above, above + 1).
      if (!bottomDegenerate) {
        indices.push(first, above, first + 1);
      }
      if (!topDegenerate) {
        indices.push(first + 1, above, above + 1);
      }
    }
  }

  if (hasCaps) {
    for (const sign of [-1, 1]) {
      const center = positions.length / 3;
      const capY = sign * halfHeight;
      positions.push(0, capY, 0);
      normals.push(0, sign, 0);
      for (let column = 0; column <= segments; column++) {
        const angle = periodicAngle(column / segments);
        positions.push(capRadius * Math.cos(angle), capY, capRadius * Math.sin(angle));
        normals.push(0, sign, 0);
      }
      for (let column = 0; column < segments; column++) {
        const first = center + column + 1;
        indices.push(center, sign > 0 ? first + 1 : first, sign > 0 ? first : first + 1);
      }
    }
  }

  return geometry(positions, normals, indices);
}
