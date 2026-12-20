import { resolveFlushParts } from './coplanar-overlap.js';
import { flushOrderOf, setFlushOrder } from './depth-layer.js';
// Sills are rigid and share one mesh in all passes. Resolve the original
// detail once, then attach its draw order to the pass-specific part copies.
const sillOrders = new WeakMap();
function resolveThresholds(parts) {
  for (const part of parts) {
    if (!part.label.startsWith('sills-')) continue;
    if (!sillOrders.has(part.geometry)) {
      const result = resolveFlushParts([part]);
      if (result.leftovers.length) console.info('Threshold diagnostics', result.leftovers);
      sillOrders.set(part.geometry, flushOrderOf(part));
    } else setFlushOrder(part, sillOrders.get(part.geometry));
  }
}

function dress(part) {
  const material = (part.material = { ...part.material }),
    label = part.label.split('-')[0];
  if (label === 'machiya' && material.name === 'oak') material.color = [1.59, 1.51, 1.49];
  if (label === 'lanterns' && material.name === 'paper') {
    material.emissiveColor = [0.093, 0.091, 0.092];
  }
  if (material.name === 'tile') {
    material.color = [1.03, 1.08, 1.21];
    material.normalScale = [0.12, 0.12];
    material.roughness = 0.48;
  }
  if (label === 'kawara' && material.name === 'paper') material.color = [1.48, 1.44, 1.37];
  if (material.name === 'paving') {
    material.color = [1.01, 1.04, 1.071];
    material.normalScale = [1.02, 1.02];
    material.roughness = 0.57;
  }
  if (label === 'acer' || label === 'shrub') material.color = [0.51, 0.475, 0.47];
  if (label.startsWith('vine')) material.color = [2.41, 2.42, 2.08];
  if (label.startsWith('maple')) material.color = [3.91, 3.87, 2.87];
  if (label.startsWith('signboard')) {
    material.emissiveColor = [0.006, 0.007, 0.01];
    material.color = [1.15, 1.51, 2.27];
  }
  if (label.startsWith('palewalker') && /Jacket|Sleeve|Cuff/.test(label)) material.color = [95, 81, 75];
  part.castShadow = false;
}

export function prepare(parts) {
  parts.forEach(dress);
  return {
    parts,
    options: { resolveCoplanar: resolveThresholds },
    moving: parts.filter((part) => /^(walker|palewalker|maple|vine)/.test(part.label)),
  };
}
