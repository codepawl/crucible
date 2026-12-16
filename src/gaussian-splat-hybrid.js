// Splat and mesh hybrid: Crucible parts standing in a Gaussian splat world.
// The renderer already depth-tests splats against parts, so occlusion both ways works on the GPU. This module adds the CPU
// steps that make a part look like it belongs in the captured place:
// - fitSplatGroundPlane finds the floor of the capture (seeded RANSAC, then a least squares refit), and
//   placeOnGroundPlane drops a part's bounds onto it.
// - buildSplatLightProbe renders the splats around a point into a small equirect of linear radiance, the input of
//   createEnvironmentMap, and estimateSplatSun picks the sun out of it even though splat colours are clipped at white.
// - createPartShadowMap rasterises parts from the sun, splatShadowVisibility looks every splat centre up in it with a
//   penumbra that widens with the distance to the occluder, and shadeSplatColors darkens the splat colours with it, for
//   attachGaussianSplats(...).update({ colors }). The shadow therefore lands on whatever the splats are, bumps and walls too.
// - compositeByDepth merges two rendered layers by depth, for a mesh layer drawn elsewhere (Cook) over a splat layer.
// Everything here is deterministic for the same input and seed.

const DISPLAY_GAMMA = 2.2;

function normalize3(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (!(length > 0)) throw new RangeError('A direction must be a non-zero vector of three finite numbers.');
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function cross3(first, second) {
  return [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
}

function dot3(first, second) {
  return first[0] * second[0] + first[1] * second[1] + first[2] * second[2];
}

function requireVector3(value, label) {
  const isVector = (Array.isArray(value) || ArrayBuffer.isView(value)) && value.length === 3 && Number.isFinite(value[0]) && Number.isFinite(value[1]) && Number.isFinite(value[2]);
  if (!isVector) throw new TypeError(`${label} must be three finite numbers, such as [0, 1, 0].`);
}

function requireNumberInRange(value, label, minimum, maximum) {
  if (!(typeof value === 'number' && value >= minimum && value <= maximum)) throw new RangeError(`${label} must be a number from ${minimum} to ${maximum}.`);
}

function requireWholeNumberInRange(value, label, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new RangeError(`${label} must be a whole number from ${minimum} to ${maximum}.`);
}

function requirePlane(plane, name) {
  if (!plane || !Number.isFinite(plane.offset)) throw new TypeError(`${name} needs the plane that fitSplatGroundPlane returns, { normal, offset }.`);
  requireVector3(plane.normal, `${name}: plane.normal`);
}

function requireProbe(probe, name) {
  const isProbe = probe && Number.isInteger(probe.width) && Number.isInteger(probe.height) && probe.width > 0 && probe.height > 0 && probe.data?.length >= probe.width * probe.height * 3;
  if (!isProbe) throw new TypeError(`${name} needs the probe that buildSplatLightProbe returns, { width, height, data } with 3 numbers for each pixel.`);
}

function requireShadowMap(map, name) {
  const isMap = map && map.basis && Number.isInteger(map.resolution) && map.texelSize > 0 && map.depth?.length === map.resolution * map.resolution;
  if (!isMap) throw new TypeError(`${name} needs the map that createPartShadowMap returns.`);
}

function requireLayer(layer, label) {
  const isLayer = layer && Number.isInteger(layer.width) && Number.isInteger(layer.height) && layer.width > 0 && layer.height > 0;
  if (!isLayer) throw new TypeError(`compositeByDepth: ${label} must be { width, height, color, depth } with a whole width and height.`);
  const pixelCount = layer.width * layer.height;
  if (layer.color?.length !== pixelCount * 4) throw new RangeError(`compositeByDepth: ${label}.color needs ${pixelCount * 4} bytes (RGBA for ${layer.width} by ${layer.height}).`);
  if (layer.depth?.length !== pixelCount) throw new RangeError(`compositeByDepth: ${label}.depth needs ${pixelCount} values (one for each pixel).`);
}

function requireSplatData(data, name) {
  if (!data || !Number.isInteger(data.count) || data.count < 0) throw new TypeError(`${name} needs splat data { count, positions, colors, scales }.`);
  if (!(data.positions?.length >= data.count * 3)) throw new RangeError(`${name}: positions needs ${data.count * 3} values.`);
  if (!(data.colors?.length >= data.count * 4)) throw new RangeError(`${name}: colors needs ${data.count * 4} bytes.`);
}

/** Splat centres in world space: `matrix` (column major, the one given to createGaussianSplats) applied to each. */
export function splatCentersInWorld(data, matrix = null) {
  requireSplatData(data, 'splatCentersInWorld');
  const centers = new Float32Array(data.count * 3);
  for (let index = 0; index < data.count; index++) {
    const x = data.positions[index * 3];
    const y = data.positions[index * 3 + 1];
    const z = data.positions[index * 3 + 2];
    if (!matrix) {
      centers.set([x, y, z], index * 3);
      continue;
    }
    for (let axis = 0; axis < 3; axis++) {
      centers[index * 3 + axis] = matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis];
    }
  }
  return centers;
}

// Small seeded generator (mulberry32) so a fit is the same for the same seed.
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function candidateIndices(data, minimumOpacity, maximumSamples, random) {
  const opaque = [];
  for (let index = 0; index < data.count; index++) {
    if (data.colors[index * 4 + 3] >= minimumOpacity * 255) opaque.push(index);
  }
  if (opaque.length <= maximumSamples) return opaque;
  const picked = new Array(maximumSamples);
  for (let slot = 0; slot < maximumSamples; slot++) picked[slot] = opaque[Math.floor(random() * opaque.length)];
  return picked;
}

function planeThrough(first, second, third) {
  const normal = cross3([second[0] - first[0], second[1] - first[1], second[2] - first[2]], [third[0] - first[0], third[1] - first[1], third[2] - first[2]]);
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(length > 1e-9)) return null;
  const unit = [normal[0] / length, normal[1] / length, normal[2] / length];
  return { normal: unit, offset: dot3(unit, first) };
}

function pointAt(centers, index) {
  return [centers[index * 3], centers[index * 3 + 1], centers[index * 3 + 2]];
}

function countInliers(centers, samples, plane, threshold) {
  let count = 0;
  for (const index of samples) {
    if (Math.abs(dot3(plane.normal, pointAt(centers, index)) - plane.offset) <= threshold) count++;
  }
  return count;
}

// Smallest eigenvector of a symmetric 3x3 matrix by Jacobi rotations: the normal of a least squares plane.
function smallestEigenvector(matrix) {
  const a = matrix.map(row => row.slice());
  const vectors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 32; sweep++) {
    for (const [first, second] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[first][second]) < 1e-15) continue;
      const theta = (a[second][second] - a[first][first]) / (2 * a[first][second]);
      const tangent = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cosine = 1 / Math.sqrt(tangent * tangent + 1);
      const sine = tangent * cosine;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][first];
        const akq = a[k][second];
        a[k][first] = cosine * akp - sine * akq;
        a[k][second] = sine * akp + cosine * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[first][k];
        const aqk = a[second][k];
        a[first][k] = cosine * apk - sine * aqk;
        a[second][k] = sine * apk + cosine * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = vectors[k][first];
        const vkq = vectors[k][second];
        vectors[k][first] = cosine * vkp - sine * vkq;
        vectors[k][second] = sine * vkp + cosine * vkq;
      }
    }
  }
  const smallest = [0, 1, 2].reduce((best, index) => (a[index][index] < a[best][best] ? index : best), 0);
  return [vectors[0][smallest], vectors[1][smallest], vectors[2][smallest]];
}

function refinePlane(centers, samples, plane, threshold, up) {
  const inliers = samples.filter(index => Math.abs(dot3(plane.normal, pointAt(centers, index)) - plane.offset) <= threshold);
  const mean = [0, 0, 0];
  for (const index of inliers) for (let axis = 0; axis < 3; axis++) mean[axis] += centers[index * 3 + axis] / inliers.length;
  const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const index of inliers) {
    const delta = [0, 1, 2].map(axis => centers[index * 3 + axis] - mean[axis]);
    for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) covariance[row][column] += delta[row] * delta[column];
  }
  let normal = normalize3(smallestEigenvector(covariance));
  if (dot3(normal, up) < 0) normal = normal.map(value => -value);
  return { normal, offset: dot3(normal, mean), point: mean, inlierCount: inliers.length };
}

/**
 * The floor of a splat capture: the plane through the most opaque splat centres within `threshold` metres whose normal is
 * within `maximumTiltDegrees` of `up`. Seeded RANSAC over at most `maximumSamples` centres, then a least squares refit of the
 * inliers. Returns `{ normal, offset, point, inlierFraction }` with `dot(normal, p) = offset` on the plane and the normal on
 * the `up` side, or throws when no level plane holds `minimumInlierFraction` of the samples.
 */
export function fitSplatGroundPlane(data, {
  matrix = null, up = [0, 1, 0], threshold = 0.03, iterations = 256, seed = 1, minimumOpacity = 0.3,
  maximumSamples = 20000, maximumTiltDegrees = 30, minimumInlierFraction = 0.05,
} = {}) {
  requireSplatData(data, 'fitSplatGroundPlane');
  if (!(threshold > 0)) throw new RangeError('fitSplatGroundPlane: threshold must be a positive distance in metres, such as 0.03.');
  requireVector3(up, 'fitSplatGroundPlane: up');
  requireWholeNumberInRange(iterations, 'fitSplatGroundPlane: iterations', 1, 100000);
  requireWholeNumberInRange(maximumSamples, 'fitSplatGroundPlane: maximumSamples', 3, 1000000);
  requireNumberInRange(minimumOpacity, 'fitSplatGroundPlane: minimumOpacity', 0, 1);
  requireNumberInRange(maximumTiltDegrees, 'fitSplatGroundPlane: maximumTiltDegrees', 0, 90);
  requireNumberInRange(minimumInlierFraction, 'fitSplatGroundPlane: minimumInlierFraction', 0, 1);
  const upAxis = normalize3(up);
  const random = seededRandom(seed);
  const centers = splatCentersInWorld(data, matrix);
  const samples = candidateIndices(data, minimumOpacity, maximumSamples, random);
  if (samples.length < 3) throw new RangeError('fitSplatGroundPlane: fewer than 3 splats reach minimumOpacity; lower it or pass more splats.');
  const minimumCosine = Math.cos(maximumTiltDegrees * Math.PI / 180);
  let best = null;
  let bestCount = 0;
  for (let attempt = 0; attempt < iterations; attempt++) {
    const triple = [0, 1, 2].map(() => samples[Math.floor(random() * samples.length)]);
    const plane = planeThrough(...triple.map(index => pointAt(centers, index)));
    if (!plane || Math.abs(dot3(plane.normal, upAxis)) < minimumCosine) continue;
    const count = countInliers(centers, samples, plane, threshold);
    if (count > bestCount) {
      best = plane;
      bestCount = count;
    }
  }
  if (!best || bestCount < minimumInlierFraction * samples.length) {
    throw new RangeError(`fitSplatGroundPlane: no plane within ${maximumTiltDegrees} degrees of up holds ${minimumInlierFraction * 100}% of the splats; raise threshold or maximumTiltDegrees, or pass the right matrix.`);
  }
  const refined = refinePlane(centers, samples, best, threshold, upAxis);
  return { normal: refined.normal, offset: refined.offset, point: refined.point, inlierFraction: refined.inlierCount / samples.length };
}

/** Height of the plane above (x, z). It reads the height along +y, so it is for a world whose up is +y. */
export function groundHeightAt(plane, x, z) {
  requirePlane(plane, 'groundHeightAt');
  if (!Number.isFinite(x) || !Number.isFinite(z)) throw new TypeError('groundHeightAt: x and z must be finite numbers, the spot on the ground in metres.');
  if (Math.abs(plane.normal[1]) < 1e-6) throw new RangeError('groundHeightAt: the plane is vertical, so it has no height at a point.');
  return (plane.offset - plane.normal[0] * x - plane.normal[2] * z) / plane.normal[1];
}

/** The y shift that puts the lowest point of `bounds` ({ minimum, maximum }, world) onto the plane under its centre, in a world whose up is +y. */
export function placeOnGroundPlane(bounds, plane) {
  if (!bounds) throw new TypeError('placeOnGroundPlane needs bounds { minimum: [x, y, z], maximum: [x, y, z] } in world space.');
  requireVector3(bounds.minimum, 'placeOnGroundPlane: bounds.minimum');
  requireVector3(bounds.maximum, 'placeOnGroundPlane: bounds.maximum');
  const centerX = (bounds.minimum[0] + bounds.maximum[0]) / 2;
  const centerZ = (bounds.minimum[2] + bounds.maximum[2]) / 2;
  return groundHeightAt(plane, centerX, centerZ) - bounds.minimum[1];
}

// Equirect pixel and direction in the convention of createEnvironmentMap (the image centre looks along -z, +y is row 0).
function directionToPixel([x, y, z], width, height) {
  const polar = Math.acos(Math.max(-1, Math.min(1, y)));
  const azimuth = Math.atan2(x, -z);
  const column = Math.min(width - 1, Math.max(0, Math.floor((azimuth / (2 * Math.PI) + 0.5) * width)));
  const row = Math.min(height - 1, Math.max(0, Math.floor((polar / Math.PI) * height)));
  return [column, row];
}

/** Direction of the centre of an equirect pixel, the inverse of the lookup above. */
export function probePixelDirection(column, row, width, height) {
  if (![column, row, width, height].every(Number.isFinite) || !(width > 0) || !(height > 0)) throw new TypeError('probePixelDirection needs a column, a row and a positive width and height in pixels.');
  const azimuth = ((column + 0.5) / width - 0.5) * 2 * Math.PI;
  const polar = ((row + 0.5) / height) * Math.PI;
  return [Math.sin(polar) * Math.sin(azimuth), Math.cos(polar), -Math.sin(polar) * Math.cos(azimuth)];
}

function splatRadius(data, index) {
  if (!data.scales) return 0.01;
  return (data.scales[index * 3] + data.scales[index * 3 + 1] + data.scales[index * 3 + 2]) / 3 * 2;
}

function writeProbeSplat(probe, depth, data, index, direction, distance) {
  const { width, height, radiance } = probe;
  const angularRadius = Math.min(0.5, splatRadius(data, index) / distance);
  const [column, row] = directionToPixel(direction, width, height);
  const rowSpan = Math.min(4, Math.floor(angularRadius / (Math.PI / height)));
  // Most splats lie behind one already written, so the colour is only made linear for a splat that wins a pixel.
  let linear = null;
  for (let rowOffset = -rowSpan; rowOffset <= rowSpan; rowOffset++) {
    const targetRow = row + rowOffset;
    if (targetRow < 0 || targetRow >= height) continue;
    const ringScale = Math.max(Math.sin(((targetRow + 0.5) / height) * Math.PI), 1 / width);
    const columnSpan = Math.min(8, Math.floor(angularRadius / ((2 * Math.PI / width) * ringScale)));
    for (let columnOffset = -columnSpan; columnOffset <= columnSpan; columnOffset++) {
      const pixel = targetRow * width + ((column + columnOffset + width) % width);
      if (distance >= depth[pixel]) continue;
      depth[pixel] = distance;
      linear ??= [0, 1, 2].map(channel => Math.pow(data.colors[index * 4 + channel] / 255, DISPLAY_GAMMA));
      radiance.set(linear, pixel * 3);
    }
  }
}

// Holes (no splat seen) take the mean of their filled neighbours, repeated until none is left. A probe with no splat at
// all is filled with `fallback`.
function fillProbeHoles(probe, depth, fallback) {
  const { width, height, radiance } = probe;
  let filled = depth.map(value => (Number.isFinite(value) ? 1 : 0));
  if (!filled.some(Boolean)) {
    for (let pixel = 0; pixel < width * height; pixel++) radiance.set(fallback, pixel * 3);
    return;
  }
  while (filled.includes(0)) {
    const next = filled.slice();
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const pixel = row * width + column;
        if (filled[pixel]) continue;
        const sum = [0, 0, 0];
        let count = 0;
        for (const [rowOffset, columnOffset] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const neighbourRow = row + rowOffset;
          if (neighbourRow < 0 || neighbourRow >= height) continue;
          const neighbour = neighbourRow * width + ((column + columnOffset + width) % width);
          if (!filled[neighbour]) continue;
          for (let channel = 0; channel < 3; channel++) sum[channel] += radiance[neighbour * 3 + channel];
          count++;
        }
        if (!count) continue;
        radiance.set(sum.map(value => value / count), pixel * 3);
        next[pixel] = 1;
      }
    }
    filled = next;
  }
}

/**
 * The splat world as seen from `center`: an equirect of linear RGB radiance (`width` x `height`, the layout of
 * createEnvironmentMap), where each pixel holds the nearest splat at least `minimumDistance` away whose opacity reaches
 * `minimumOpacity`. Splat colours are display-referred, so they are linearised with gamma 2.2. Returns
 * `{ width, height, data, coverage }`, coverage being the share of pixels a splat reached before the holes were filled.
 */
export function buildSplatLightProbe(data, {
  center, matrix = null, width = 64, height = 32, minimumDistance = 0.5, minimumOpacity = 0.3, fallback = [0.5, 0.5, 0.5],
} = {}) {
  requireSplatData(data, 'buildSplatLightProbe');
  if (!Array.isArray(center) || center.length !== 3 || !center.every(Number.isFinite)) throw new TypeError('buildSplatLightProbe: center must be [x, y, z], the point the mesh stands at.');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 4 || height < 2 || width > 1024 || height > 512) throw new RangeError('buildSplatLightProbe: width must be 4 to 1024 and height 2 to 512 whole pixels.');
  requireVector3(fallback, 'buildSplatLightProbe: fallback');
  if (!(minimumDistance >= 0)) throw new RangeError('buildSplatLightProbe: minimumDistance must be 0 or a positive distance in metres.');
  requireNumberInRange(minimumOpacity, 'buildSplatLightProbe: minimumOpacity', 0, 1);
  const centers = splatCentersInWorld(data, matrix);
  const probe = { width, height, radiance: new Float32Array(width * height * 3) };
  const depth = new Float32Array(width * height).fill(Infinity);
  for (let index = 0; index < data.count; index++) {
    if (data.colors[index * 4 + 3] < minimumOpacity * 255) continue;
    const offsetX = centers[index * 3] - center[0];
    const offsetY = centers[index * 3 + 1] - center[1];
    const offsetZ = centers[index * 3 + 2] - center[2];
    const distance = Math.hypot(offsetX, offsetY, offsetZ);
    if (!(distance >= minimumDistance)) continue;
    writeProbeSplat(probe, depth, data, index, [offsetX / distance, offsetY / distance, offsetZ / distance], distance);
  }
  const coverage = depth.reduce((count, value) => count + (Number.isFinite(value) ? 1 : 0), 0) / depth.length;
  fillProbeHoles(probe, depth, fallback.map(value => Math.pow(value, DISPLAY_GAMMA)));
  return { width, height, data: probe.radiance, coverage };
}

function luminance(data, pixel) {
  return 0.2126 * data[pixel * 3] + 0.7152 * data[pixel * 3 + 1] + 0.0722 * data[pixel * 3 + 2];
}

/**
 * The sun of a splat light probe. Splat colours clip at white, so the sun is not 20 times the mean as in an HDR
 * (sunFromEnvironmentMap); it is the cluster of the brightest sky pixels instead: pixels above the horizon within
 * `brightFraction` of the brightest one, averaged by solid angle. Returns `{ lightDirection, keyColor, skyColor, area }`
 * (`area` the cluster's share of the upper sky), or `null` when the cluster covers more than `maximumArea` of the sky
 * (overcast: no single bright patch) or the sky holds no pixel brighter than `minimumLuminance`.
 */
export function estimateSplatSun(probe, { brightFraction = 0.92, maximumArea = 0.08, minimumLuminance = 0.6 } = {}) {
  requireProbe(probe, 'estimateSplatSun');
  requireNumberInRange(brightFraction, 'estimateSplatSun: brightFraction', 0, 1);
  requireNumberInRange(maximumArea, 'estimateSplatSun: maximumArea', 0, 1);
  const { width, height, data } = probe;
  const upperRows = Math.floor(height / 2);
  let peak = 0;
  for (let pixel = 0; pixel < upperRows * width; pixel++) peak = Math.max(peak, luminance(data, pixel));
  if (!(peak >= minimumLuminance)) return null;
  const direction = [0, 0, 0];
  const color = [0, 0, 0];
  const sky = [0, 0, 0];
  let clusterWeight = 0;
  let skyWeight = 0;
  for (let row = 0; row < upperRows; row++) {
    const weight = Math.sin(((row + 0.5) / height) * Math.PI);
    for (let column = 0; column < width; column++) {
      const pixel = row * width + column;
      const inCluster = luminance(data, pixel) >= brightFraction * peak;
      const target = inCluster ? color : sky;
      for (let channel = 0; channel < 3; channel++) target[channel] += data[pixel * 3 + channel] * weight;
      if (!inCluster) {
        skyWeight += weight;
        continue;
      }
      const pixelDirection = probePixelDirection(column, row, width, height);
      for (let axis = 0; axis < 3; axis++) direction[axis] += pixelDirection[axis] * weight;
      clusterWeight += weight;
    }
  }
  const area = clusterWeight / (clusterWeight + skyWeight);
  if (area > maximumArea) return null;
  const strongest = Math.max(...color);
  return {
    lightDirection: normalize3(direction),
    keyColor: color.map(value => value / strongest),
    skyColor: skyWeight > 0 ? sky.map(value => value / skyWeight) : [0, 0, 0],
    area,
  };
}

/** The probe with its sun cluster replaced by the sky around it, so image lighting from it does not add a second sun to the key light. */
export function removeSunFromProbe(probe, sun, { brightFraction = 0.92 } = {}) {
  requireProbe(probe, 'removeSunFromProbe');
  requireNumberInRange(brightFraction, 'removeSunFromProbe: brightFraction', 0, 1);
  if (sun) requireVector3(sun.skyColor, 'removeSunFromProbe: sun.skyColor');
  const data = probe.data.slice();
  if (!sun) return { ...probe, data };
  const upperRows = Math.floor(probe.height / 2);
  let peak = 0;
  for (let pixel = 0; pixel < upperRows * probe.width; pixel++) peak = Math.max(peak, luminance(probe.data, pixel));
  for (let pixel = 0; pixel < upperRows * probe.width; pixel++) {
    if (luminance(probe.data, pixel) >= brightFraction * peak) data.set(sun.skyColor, pixel * 3);
  }
  return { ...probe, data };
}

function lightBasis(lightDirection) {
  const toward = normalize3(lightDirection);
  const helper = Math.abs(toward[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const right = normalize3(cross3(helper, toward));
  const upward = cross3(toward, right);
  return { toward, right, upward };
}

function transformPoint(matrix, positions, offset) {
  const x = positions[offset];
  const y = positions[offset + 1];
  const z = positions[offset + 2];
  return [0, 1, 2].map(axis => matrix[axis] * x + matrix[4 + axis] * y + matrix[8 + axis] * z + matrix[12 + axis]);
}

function projectParts(parts, basis) {
  const triangles = [];
  for (const part of parts) {
    const { positions, indices } = part.geometry;
    const projected = [];
    for (let offset = 0; offset < positions.length; offset += 3) {
      const world = part.matrix ? transformPoint(part.matrix, positions, offset) : [positions[offset], positions[offset + 1], positions[offset + 2]];
      projected.push([dot3(world, basis.right), dot3(world, basis.upward), dot3(world, basis.toward)]);
    }
    const triangleIndices = indices ?? Array.from({ length: projected.length }, (_, index) => index);
    for (let index = 0; index + 2 < triangleIndices.length; index += 3) {
      triangles.push([projected[triangleIndices[index]], projected[triangleIndices[index + 1]], projected[triangleIndices[index + 2]]]);
    }
  }
  return triangles;
}

function rasterizeTriangle(map, triangle) {
  const { resolution, minimum, texelSize, depth } = map;
  const points = triangle.map(([u, v, w]) => [(u - minimum[0]) / texelSize, (v - minimum[1]) / texelSize, w]);
  const area = (points[1][0] - points[0][0]) * (points[2][1] - points[0][1]) - (points[2][0] - points[0][0]) * (points[1][1] - points[0][1]);
  if (Math.abs(area) < 1e-12) return;
  const columnStart = Math.max(0, Math.floor(Math.min(points[0][0], points[1][0], points[2][0])));
  const columnEnd = Math.min(resolution - 1, Math.ceil(Math.max(points[0][0], points[1][0], points[2][0])));
  const rowStart = Math.max(0, Math.floor(Math.min(points[0][1], points[1][1], points[2][1])));
  const rowEnd = Math.min(resolution - 1, Math.ceil(Math.max(points[0][1], points[1][1], points[2][1])));
  for (let row = rowStart; row <= rowEnd; row++) {
    for (let column = columnStart; column <= columnEnd; column++) {
      const x = column + 0.5;
      const y = row + 0.5;
      const first = ((points[1][0] - x) * (points[2][1] - y) - (points[2][0] - x) * (points[1][1] - y)) / area;
      const second = ((points[2][0] - x) * (points[0][1] - y) - (points[0][0] - x) * (points[2][1] - y)) / area;
      const third = 1 - first - second;
      if (first < 0 || second < 0 || third < 0) continue;
      const height = first * points[0][2] + second * points[1][2] + third * points[2][2];
      const texel = row * resolution + column;
      const replaces = map.surface === 'farthest' ? depth[texel] === -Infinity || height < depth[texel] : height > depth[texel];
      if (replaces) depth[texel] = height;
    }
  }
}

/**
 * A shadow map of `parts` (`{ geometry: { positions, indices }, matrix }`, as createAgentScene gives them) seen from the sun:
 * an orthographic grid across the parts' footprint plus `margin` metres, holding per texel the height toward the sun of
 * the nearest surface (`-Infinity` where no part is). `lightDirection` points toward the sun. `surface: 'farthest'` keeps
 * the surface farthest from the light instead (the underside of a car seen from above), which is the one a contact
 * shadow measures its distance to.
 */
export function createPartShadowMap(parts, { lightDirection, resolution = 512, margin = 2, surface = 'nearest' } = {}) {
  if (!Array.isArray(parts) || parts.length === 0) throw new TypeError('createPartShadowMap needs at least one part with geometry.positions.');
  if (surface !== 'nearest' && surface !== 'farthest') throw new RangeError("createPartShadowMap: surface must be 'nearest' or 'farthest'.");
  if (!Number.isInteger(resolution) || resolution < 8 || resolution > 4096) throw new RangeError('createPartShadowMap: resolution must be a whole number from 8 to 4096.');
  requireVector3(lightDirection, 'createPartShadowMap: lightDirection (it points toward the light)');
  if (!(margin >= 0) || !Number.isFinite(margin)) throw new RangeError('createPartShadowMap: margin must be 0 or a positive distance in metres.');
  for (const part of parts) {
    if (!(part?.geometry?.positions?.length >= 9)) throw new TypeError('createPartShadowMap: every part needs geometry.positions with at least one triangle.');
  }
  const basis = lightBasis(lightDirection);
  const triangles = projectParts(parts, basis);
  const minimum = [Infinity, Infinity];
  const maximum = [-Infinity, -Infinity];
  for (const triangle of triangles) {
    for (const [u, v] of triangle) {
      minimum[0] = Math.min(minimum[0], u - margin);
      minimum[1] = Math.min(minimum[1], v - margin);
      maximum[0] = Math.max(maximum[0], u + margin);
      maximum[1] = Math.max(maximum[1], v + margin);
    }
  }
  const texelSize = Math.max(maximum[0] - minimum[0], maximum[1] - minimum[1]) / resolution;
  const map = { basis, resolution, minimum, texelSize, surface, depth: new Float32Array(resolution * resolution).fill(-Infinity) };
  for (const triangle of triangles) rasterizeTriangle(map, triangle);
  return map;
}

function blockerAt(map, column, row) {
  if (column < 0 || row < 0 || column >= map.resolution || row >= map.resolution) return -Infinity;
  return map.depth[row * map.resolution + column];
}

// Percentage-closer soft shadow for one point: find how far above it the blockers sit, widen the filter with that
// distance, then count the texels in the filter that block it. The width is used as a filter radius over coarse taps, so
// the edge is about twice as wide as a sun disc of `sunAngularRadius` gives: treat that option as a look control.
function visibilityAt(map, u, v, height, { bias, sunAngularRadius, minimumSoftness, maximumSoftness, fadeDistance }) {
  const column = Math.floor((u - map.minimum[0]) / map.texelSize);
  const row = Math.floor((v - map.minimum[1]) / map.texelSize);
  const searchRadius = Math.max(1, Math.round(maximumSoftness / map.texelSize));
  const searchStep = Math.max(1, Math.floor(searchRadius / 4));
  let blockerSum = 0;
  let blockerCount = 0;
  for (let rowOffset = -searchRadius; rowOffset <= searchRadius; rowOffset += searchStep) {
    for (let columnOffset = -searchRadius; columnOffset <= searchRadius; columnOffset += searchStep) {
      const blocker = blockerAt(map, column + columnOffset, row + rowOffset);
      if (blocker > height + bias) {
        blockerSum += blocker - height;
        blockerCount++;
      }
    }
  }
  if (blockerCount === 0) return 1;
  const penumbra = Math.min(maximumSoftness, Math.max(minimumSoftness, (blockerSum / blockerCount) * Math.tan(sunAngularRadius) * 2));
  const filterRadius = Math.max(1, Math.round(penumbra / map.texelSize));
  const filterStep = Math.max(1, Math.floor(filterRadius / 3));
  let lit = 0;
  let total = 0;
  for (let rowOffset = -filterRadius; rowOffset <= filterRadius; rowOffset += filterStep) {
    for (let columnOffset = -filterRadius; columnOffset <= filterRadius; columnOffset += filterStep) {
      total++;
      if (!(blockerAt(map, column + columnOffset, row + rowOffset) > height + bias)) lit++;
    }
  }
  const reach = Math.max(0, 1 - (blockerSum / blockerCount) / fadeDistance);
  return 1 - (1 - lit / total) * reach;
}

/**
 * How much sun each splat centre (world, 3 numbers each) still gets past the parts in `map`: 1 lit, 0 in full shadow.
 * `sunAngularRadius` (radians) widens the penumbra with the distance to the occluder; `minimumSoftness` and
 * `maximumSoftness` (metres) clamp it. `fadeDistance` (metres, default none) fades the shadow out as the occluder gets that
 * far from the splat, for a contact shadow that only shows close under a part. A splat outside the map is lit.
 */
export function splatShadowVisibility(centers, map, { bias = 0.02, sunAngularRadius = 0.02, minimumSoftness = 0.02, maximumSoftness = 0.4, fadeDistance = Infinity } = {}) {
  if (!(centers?.length >= 0) || centers.length % 3 !== 0) throw new TypeError('splatShadowVisibility: centers must hold 3 numbers for each splat, as splatCentersInWorld returns.');
  requireShadowMap(map, 'splatShadowVisibility');
  if (!(maximumSoftness > 0) || !(minimumSoftness >= 0) || minimumSoftness > maximumSoftness) throw new RangeError('splatShadowVisibility: minimumSoftness and maximumSoftness are metres with 0 <= minimumSoftness <= maximumSoftness.');
  if (!(fadeDistance > 0)) throw new RangeError('splatShadowVisibility: fadeDistance must be a positive distance in metres, or Infinity for no fade.');
  const count = centers.length / 3;
  const visibility = new Float32Array(count).fill(1);
  const options = { bias, sunAngularRadius, minimumSoftness, maximumSoftness, fadeDistance };
  const extent = map.texelSize * map.resolution;
  const { right, upward, toward } = map.basis;
  // No array per splat: this loop runs over every splat near a part, for every light direction, on every moved frame.
  for (let index = 0; index < count; index++) {
    const x = centers[index * 3];
    const y = centers[index * 3 + 1];
    const z = centers[index * 3 + 2];
    const u = x * right[0] + y * right[1] + z * right[2];
    const v = x * upward[0] + y * upward[1] + z * upward[2];
    if (u < map.minimum[0] || v < map.minimum[1] || u > map.minimum[0] + extent || v > map.minimum[1] + extent) continue;
    visibility[index] = visibilityAt(map, u, v, x * toward[0] + y * toward[1] + z * toward[2], options);
  }
  return visibility;
}

/**
 * New splat colours: each splat's colour times the light it keeps. A splat the sun no longer reaches (visibility 0) keeps
 * `shadowTint` of its colour per channel (the sky's share of the light, bluish outdoors); `occlusion` (optional, 1 open,
 * 0 closed, such as splatShadowVisibility with the light straight up and a wide penumbra) takes a further
 * `occlusionStrength` from it for the contact shadow under a part. Opacity is unchanged.
 */
export function shadeSplatColors(colors, visibility, { occlusion = null, shadowTint = [0.42, 0.45, 0.55], occlusionStrength = 0.5 } = {}) {
  if (!(visibility?.length >= 0)) throw new TypeError('shadeSplatColors: visibility must be the array that splatShadowVisibility returns.');
  requireVector3(shadowTint, 'shadeSplatColors: shadowTint');
  requireNumberInRange(occlusionStrength, 'shadeSplatColors: occlusionStrength', 0, 1);
  const count = visibility.length;
  if (occlusion && occlusion.length < count) throw new RangeError(`shadeSplatColors: occlusion needs ${count} values, one for each visibility value.`);
  if (!(colors?.length >= count * 4)) throw new RangeError(`shadeSplatColors: colors needs ${count * 4} bytes for ${count} visibility values.`);
  const shaded = new Uint8Array(colors.slice(0, count * 4));
  for (let index = 0; index < count; index++) {
    const shadow = 1 - visibility[index];
    const closed = occlusion ? (1 - occlusion[index]) * occlusionStrength : 0;
    if (shadow <= 0 && closed <= 0) continue;
    for (let channel = 0; channel < 3; channel++) {
      const linear = Math.pow(colors[index * 4 + channel] / 255, DISPLAY_GAMMA);
      const lit = linear * (1 - shadow * (1 - shadowTint[channel])) * (1 - closed);
      shaded[index * 4 + channel] = Math.round(Math.pow(lit, 1 / DISPLAY_GAMMA) * 255);
    }
  }
  return shaded;
}

/**
 * Merges two rendered layers of the same size per pixel by depth (smaller is nearer; Infinity is empty): the overlay
 * pixel wins where it is nearer, blended by its alpha. With `ignoreDepth` the overlay is pasted on top whatever its
 * depth, the naive composite that puts a car in front of the wall it stands behind. Layers are
 * `{ width, height, color: Uint8ClampedArray RGBA, depth: Float32Array }`; the result has the same shape.
 */
export function compositeByDepth(base, overlay, { ignoreDepth = false } = {}) {
  requireLayer(base, 'base');
  requireLayer(overlay, 'overlay');
  if (base.width !== overlay.width || base.height !== overlay.height) throw new RangeError('compositeByDepth: both layers must have the same width and height.');
  const pixelCount = base.width * base.height;
  const color = new Uint8ClampedArray(base.color);
  const depth = new Float32Array(base.depth);
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    const alpha = overlay.color[pixel * 4 + 3] / 255;
    if (alpha <= 0) continue;
    if (!ignoreDepth && !(overlay.depth[pixel] < base.depth[pixel])) continue;
    for (let channel = 0; channel < 3; channel++) {
      color[pixel * 4 + channel] = overlay.color[pixel * 4 + channel] * alpha + base.color[pixel * 4 + channel] * (1 - alpha);
    }
    color[pixel * 4 + 3] = Math.max(base.color[pixel * 4 + 3], overlay.color[pixel * 4 + 3]);
    depth[pixel] = Math.min(depth[pixel], overlay.depth[pixel]);
  }
  return { width: base.width, height: base.height, color, depth };
}
