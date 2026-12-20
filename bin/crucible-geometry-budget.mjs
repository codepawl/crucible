// A cheap preflight for generated inline geometry. The MCP compiler still
// validates descriptors, deduplicates geometry and accounts for checkpoints.
const maxNodes = 4096;
const maxVertices = 250_000;
// Leave headroom for ignored shape types and staged resources.
const target = maxVertices * 0.8;
const maxGrid = 2048;
const maxOperations = 256;
const maxLayers = 8;

// Mirror common scene-v2 primitive costs without loading the rendering bundle.
function primitiveCost(geo) {
  if (!geo) return 0;
  for (const key of ['segments', 'radialSegments', 'subdivisions', 'rings', 'sides', 'bevelSegments']) {
    if (geo[key] !== undefined && !Number.isInteger(geo[key])) return 0;
  }
  const segments = geo.segments ?? geo.radialSegments ?? 64;
  switch (geo.type) {
    case 'box': return geo.bevel ? 6 * (2 * (geo.subdivisions ?? 6) + 2) ** 2 : 24;
    case 'sphere': return (segments + 1) * ((geo.rings ?? 40) + 1);
    case 'cylinder': return (segments + 1) * (geo.bevel ? 2 * (geo.bevelSegments ?? 6) + 2 : 2) + 2 * (segments + 2);
    case 'cone': return 4 * segments + 6;
    case 'torus': return ((geo.segments ?? 96) + 1) * ((geo.sides ?? 24) + 1) + 2 * ((geo.sides ?? 24) + 2);
    case 'line': return 6 * (geo.radialSegments ?? 8) + 2;
    default: return 0;
  }
}

function copies(geo) {
  if (geo?.type !== 'array') return 0;
  if (geo.grid) {
    const counts = geo.grid.counts;
    if (!Array.isArray(counts) || counts.length !== 3 || counts.some(n => !Number.isInteger(n) || n < 1)) return 0;
    const total = counts[0] * counts[1] * counts[2];
    return total <= maxGrid ? total : 0;
  }
  const count = geo.curve ? geo.curve.count : geo.count;
  return Number.isInteger(count) && count > 0 && count <= (geo.curve ? maxGrid : 256) ? count : 0;
}

function cost(geo) {
  let multiplier = 1;
  for (let depth = 0; geo?.type === 'array'; depth++) {
    const count = copies(geo);
    if (depth === maxLayers || !count) return 0;
    if (geo.realize !== false) multiplier *= count;
    geo = geo.item;
  }
  const vertices = multiplier * primitiveCost(geo);
  return Number.isSafeInteger(vertices) && vertices > 0 ? vertices : 0;
}

// Only simple translations commute. Preserve authored offsets, including sign.
// Pulling a second independent axis into the grid reduces the shared mesh too.
function axis(geo) {
  if (geo?.type !== 'array' || Object.keys(geo).some(key => !['type', 'item', 'offset', 'count'].includes(key))) return -1;
  const v = geo.offset;
  if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite) || v.filter(Boolean).length !== 1) return -1;
  return v.findIndex(Boolean);
}

function gridFor(outer, available) {
  const first = axis(outer);
  if (first < 0) return;
  let inner = outer.item;
  const skipped = [];
  while (axis(inner) === first && skipped.length < maxLayers) {
    skipped.push(inner);
    inner = inner.item;
  }
  const second = axis(inner);
  if (second < 0 || second === first || copies(outer) * copies(inner) > Math.min(maxGrid, available)) return;
  const counts = [1, 1, 1];
  const spacing = [0, 0, 0];
  counts[first] = outer.count;
  counts[second] = inner.count;
  spacing[first] = outer.offset[first];
  spacing[second] = inner.offset[second];
  const item = skipped.reduceRight((child, layer) => ({ ...layer, item: child }), inner.item);
  return { type: 'array', grid: { counts, spacing }, item, realize: false };
}

function shareable(node, reserved) {
  if (reserved.has(node.id)) return false;
  const geo = node?.geo;
  if (geo?.type !== 'array' || copies(geo) < 2 || geo.realize !== undefined || geo.merge || geo.relativeOffset) return false;
  return !['place', 'anchors', 'ports', 'relations', 'instances', 'skin', 'decal', 'faceImages', 'depthLayer',
    'billboard', 'blend', 'rayVisibility', 'pivot'].some(key => node[key] !== undefined);
}

function plan(recipe, edits) {
  const nodes = recipe?.nodes ?? [];
  const geometries = recipe?.geometries ?? [];
  const replacements = new Map();
  const hints = [];
  if (!Array.isArray(nodes) || !Array.isArray(geometries) || nodes.length > maxNodes || geometries.length > 256 ||
      (recipe?.schemaVersion !== undefined && recipe.schemaVersion !== 2)) return { replacements, hints };
  const existing = new Map(nodes.map(node => [node?.id, node]));
  const reserved = new Set();
  let occupied = nodes.length;
  let vertices = geometries.reduce((total, geo) => total + cost(geo), 0);
  const candidates = [];
  function account(node, key, editable) {
    if (typeof node?.id === 'string' && node.id.includes('.__inst.')) reserved.add(node.id.split('.__inst.')[0]);
    const estimate = cost(node?.geo);
    vertices += estimate;
    if (node?.geo?.realize === false) occupied += copies(node.geo) || maxNodes;
    if (editable && estimate) candidates.push({ node, key, estimate });
  }
  for (const node of nodes) account(node, node, !edits);
  for (const operation of edits ?? []) {
    if (operation?.type === 'add-node') {
      occupied++;
      account(operation.node, operation, true);
    } else if (operation?.type === 'set-node' && operation.geo) {
      account({ ...existing.get(operation.id), ...operation }, operation, true);
    }
  }
  if (vertices <= target) return { replacements, hints };
  candidates.sort((a, b) => b.estimate - a.estimate);
  for (const { node, key, estimate } of candidates) {
    if (vertices <= target) break;
    const geo = node.geo;
    const available = maxNodes - occupied;
    if (!shareable(node, reserved) || copies(geo) > available) continue;
    const grid = cost(geo.item) > target / 8 && gridFor(geo, available);
    const shared = grid || { ...geo, realize: false };
    const sharedCost = cost(shared);
    if (sharedCost > maxVertices) continue;
    replacements.set(key, shared);
    occupied += copies(shared);
    vertices -= estimate - sharedCost;
  }
  if (vertices > maxVertices) {
    const largest = candidates.find(entry => entry.node.geo?.type === 'array' && !replacements.has(entry.key)) ?? candidates[0];
    const name = typeof largest?.node.id === 'string' ? largest.node.id.slice(0, 80) : 'the largest repeated part';
    hints.push('Estimated ' + vertices + ' vertices including existing meshes. Reduce subdivisions or split ' +
      name + ' into smaller repeated sections. Keep other parts unchanged.');
  }
  return { replacements, hints };
}

export function prepareRecipe(recipe) {
  const { replacements, hints } = plan(recipe);
  if (!replacements.size) return { recipe, hints };
  const nodes = recipe.nodes.map(node => replacements.has(node) ? { ...node, geo: replacements.get(node) } : node);
  return { recipe: { ...recipe, nodes }, hints };
}

export function prepareOperations(operations, recipe) {
  if (!Array.isArray(operations) || operations.length > maxOperations) return { operations, hints: [] };
  const { replacements, hints } = plan(recipe, operations);
  if (!replacements.size) return { operations, hints };
  const prepared = operations.map(operation => {
    if (!replacements.has(operation)) return operation;
    const geo = replacements.get(operation);
    return operation.type === 'add-node' ? { ...operation, node: { ...operation.node, geo } } : { ...operation, geo };
  });
  return { operations: prepared, hints };
}
