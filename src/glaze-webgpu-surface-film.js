import { boundedNumber } from './physics-values.js';

// Finite volumes on a moving triangle mesh. Positions are in metres.
export function createSurfaceFilm({ positions, indices, viscosity = .001, surfaceTension = .072, wetting = 1, evaporation = 0, capacity = .001 }) {
  boundedNumber(viscosity, 'viscosity', 1e-6, 100, .001);
  boundedNumber(surfaceTension, 'surfaceTension', 0, 10, .072);
  boundedNumber(wetting, 'wetting', 0, 1, .5);
  boundedNumber(evaporation, 'evaporation', 0, 1, 0);
  if (!positions.length || positions.length % 3 || !positions.every(Number.isFinite) || indices.length % 3) {
    throw new RangeError('Supply finite indexed triangles in metres.');
  }
  boundedNumber(capacity, 'capacity', 1e-7, .01, .00005);
  const count = positions.length / 3;
  const depth = new Float32Array(count);
  const area = new Float64Array(count);
  const volume = new Float64Array(count);
  const pressure = new Float64Array(count);
  const laplacian = new Float64Array(count);
  const outgoing = new Float64Array(count);
  const incoming = new Float64Array(count);
  const delta = new Float64Array(count);
  const edges = [];
  const lookup = new Map();
  const ids = new Uint32Array(count);
  const nodes = [];
  // Weld duplicated texture seams once. Connectivity stays fixed during motion.
  for (let i = 0; i < count; i++) {
    const key = [0, 1, 2].map(k => Math.round(positions[3 * i + k] * 1e7)).join(',');
    if (!lookup.has(key)) {
      nodes.push(i);
      lookup.set(key, i);
    }
    ids[i] = lookup.get(key);
  }
  function length(a, b) {
    return Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
  }
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = [ids[indices[i]], ids[indices[i + 1]], ids[indices[i + 2]]];
    if (triangle.includes(undefined)) throw new RangeError('Check film triangle indices.');
    const sides = triangle.map((a, j) => length(a, triangle[(j + 1) % 3]));
    const half = .5 * (sides[0] + sides[1] + sides[2]);
    const share = Math.sqrt(Math.max(0, half * (half - sides[0]) * (half - sides[1]) * (half - sides[2]))) / 3;
    if (share < 1e-14) continue;
    for (let j = 0; j < 3; j++) {
      const a = triangle[j];
      area[a] += share;
      edges.push({ a, b: triangle[(j + 1) % 3], weight: share / Math.max(1e-8, sides[j] ** 2), flux: 0 });
    }
  }
  // A dry edge contributes neither a depth gradient nor flux. Rebuild the
  // frontier every substep so water entering a dry vertex can keep moving.
  const incident = Array.from({ length: count }, () => []);
  for (const edge of edges) {
    incident[edge.a].push(edge);
    incident[edge.b].push(edge);
  }
  const frontier = [];
  let total = 0;
  function deposit(point, amount, radius) {
    boundedNumber(amount, 'amount', 0, 1, 1e-9);
    boundedNumber(radius, 'radius', 1e-6, 10, .002);
    if (point.length !== 3 || !point.every(Number.isFinite)) throw new RangeError('Supply a finite contact point.');
    let sum = 0;
    let nearest = -1;
    let best = Infinity;
    const local = [];
    for (const i of nodes) {
      if (!area[i]) continue;
      const distance = (positions[3 * i] - point[0]) ** 2 + (positions[3 * i + 1] - point[1]) ** 2 + (positions[3 * i + 2] - point[2]) ** 2;
      if (distance < best) {
        best = distance;
        nearest = i;
      }
      if (distance >= radius ** 2) continue;
      const weight = area[i] * (1 - distance / radius ** 2) ** 2;
      local.push([i, weight]);
      sum += weight;
    }
    if (nearest < 0) throw new RangeError('Provide a nondegenerate surface.');
    if (!sum) local.push([nearest, 1]);
    let accepted = 0;
    for (const [i, weight] of local) {
      const fraction = amount * weight / (sum || 1);
      const added = Math.min(fraction, Math.max(0, capacity * area[i] - volume[i]));
      volume[i] += added;
      accepted += added;
    }
    total += accepted;
    return Math.max(0, amount - accepted);
  }
  function step(seconds) {
    laplacian.fill(0);
    outgoing.fill(0);
    incoming.fill(0);
    delta.fill(0);
    for (const i of nodes) depth[i] = area[i] ? volume[i] / area[i] : 0;
    frontier.length = 0;
    for (const i of nodes) {
      if (!depth[i]) continue;
      for (const edge of incident[i]) {
        if (edge.a === i || !depth[edge.a]) frontier.push(edge);
      }
    }
    for (const { a, b, weight } of frontier) {
      const gradient = (depth[b] - depth[a]) * weight;
      laplacian[a] += gradient;
      laplacian[b] -= gradient;
    }
    for (const i of nodes) {
      const curvature = laplacian[i] / Math.max(area[i], 1e-12);
      pressure[i] = 9810 * (positions[i * 3 + 1] + depth[i]) - surfaceTension * curvature;
    }
    // Lubrication flux h^3 / (3 mu). Limit all outgoing edges together.
    for (const edge of frontier) {
      const { a, b, weight } = edge;
      const donor = pressure[a] > pressure[b] ? a : b;
      const mobility = Math.min(.0004, depth[donor]) ** 3 / (3 * viscosity);
      const adhesion = (1 - wetting) * surfaceTension * 8;
      const difference = pressure[a] - pressure[b];
      edge.flux = seconds * mobility * weight * Math.sign(difference) * Math.max(0, Math.abs(difference) - adhesion);
      incoming[donor === a ? b : a] += Math.abs(edge.flux);
      outgoing[donor] += Math.abs(edge.flux);
    }
    for (const { a, b, flux } of frontier) {
      if (!flux) continue;
      const donor = flux > 0 ? a : b;
      const receiver = flux > 0 ? b : a;
      const space = Math.max(0, area[receiver] * capacity - volume[receiver]);
      const transfer = flux * Math.min(1, space / incoming[receiver], .18 * volume[donor] / outgoing[donor]);
      delta[a] -= transfer;
      delta[b] += transfer;
    }
    total = 0;
    for (const i of nodes) {
      volume[i] = Math.max(0, volume[i] + delta[i] - evaporation * seconds * area[i]);
      total += volume[i];
    }
  }
  function advance(seconds) {
    boundedNumber(seconds, 'seconds', 0, 1, .016);
    const steps = Math.ceil(seconds * 96);
    for (let i = 0; i < steps && total; i++) step(seconds / steps);
    for (let i = 0; i < count; i++) {
      const node = ids[i];
      depth[i] = area[node] ? volume[node] / area[node] : 0;
    }
  }
  function reset() {
    volume.fill(0);
    depth.fill(0);
    total = 0;
  }
  return { deposit, advance, reset, depth, get volume() { return total; } };
}
