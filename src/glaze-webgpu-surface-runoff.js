import { boundedNumber } from './physics-values.js';

// Trace down through the same moving hierarchy used by splash contacts.
// Reject overhangs above the current bead, such as a foot over a leaf.
export function sampleRunoffSurface(tree, x, z, ceiling) {
  let cursor = 0;
  let best = null;
  const end = Math.min(tree.length, tree[3] * 4);
  while (cursor + 8 <= end) {
    const escape = tree[cursor + 3] * 4;
    if (x < tree[cursor] || x > tree[cursor + 4] || z < tree[cursor + 2] || z > tree[cursor + 6] ||
        tree[cursor + 1] > ceiling || (best && tree[cursor + 5] < best.height)) {
      if (escape <= cursor) throw new RangeError('Invalid runoff hierarchy escape index.');
      cursor = escape;
      continue;
    }
    const count = tree[cursor + 7];
    cursor += 8;
    for (let j = 0; j < count && cursor + 12 <= end; j++, cursor += 12) {
      const originX = tree[cursor];
      const originY = tree[cursor + 1];
      const originZ = tree[cursor + 2];
      const edgeX = tree[cursor + 4] - originX;
      const edgeY = tree[cursor + 5] - originY;
      const edgeZ = tree[cursor + 6] - originZ;
      const sideX = tree[cursor + 8] - originX;
      const sideY = tree[cursor + 9] - originY;
      const sideZ = tree[cursor + 10] - originZ;
      const determinant = edgeX * sideZ - sideX * edgeZ;
      if (Math.abs(determinant) < 1e-13) continue;
      const u = ((x - originX) * sideZ - (z - originZ) * sideX) / determinant;
      const v = ((z - originZ) * edgeX - (x - originX) * edgeZ) / determinant;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const height = originY + u * edgeY + v * sideY;
      if (height > ceiling || (best && best.height >= height)) continue;
      const slopeX = (edgeY * sideZ - sideY * edgeZ) / determinant;
      const slopeZ = (edgeX * sideY - sideX * edgeY) / determinant;
      const length = Math.hypot(slopeX, 1, slopeZ);
      best = { height, surface: tree[cursor + 3], normal: [-slopeX / length, 1 / length, -slopeZ / length] };
    }
  }
  return best;
}

export function createSurfaceRunoff({ tree, level, acceleration, rimDelay, onLand, onDetach, onTransfer }) {
  if (!(tree instanceof Float32Array) || tree.length < 8) throw new TypeError('Supply a packed float32 triangle hierarchy.');
  boundedNumber(level, 'level', -1000, 1000, 0);
  const drops = [];
  function deposit(hit) {
    const [x, y, z] = hit.position;
    const [horizontal, vertical, depth] = hit.velocity;
    if (![x, y, z, horizontal, vertical, depth, ...hit.normal].every(Number.isFinite) || hit.normal.length !== 3) {
      throw new TypeError('Supply finite position, velocity and normal vectors.');
    }
    const normal = hit.normal;
    const radius = boundedNumber(hit.radius, 'radius', .00001, .1, .001);
    const speed = horizontal * normal[0] + vertical * normal[1] + depth * normal[2];
    const velocity = [.14 * (horizontal - speed * normal[0]), 0, .14 * (depth - speed * normal[2])];
    const drop = { x, y, z, velocity, radius, normal, surface: hit.surface, source: hit.surface, age: 0, airborne: false };
    drops.push(drop);
    return drop;
  }
  function advanceDrop(drop, seconds) {
    const { velocity, radius } = drop;
    const oldHeight = drop.y;
    drop.age += seconds;
    if (drop.hold > 0) {
      drop.hold -= seconds;
      if (drop.hold > 0) return true;
      drop.airborne = true;
      onDetach?.(drop);
    }
    if (!drop.airborne) {
      const [x, y, z] = drop.normal;
      const drive = acceleration?.(drop) ?? [0, 0];
      const drag = Math.exp(-seconds * 5);
      velocity[0] = drag * (velocity[0] + (9.81 * x * y + drive[0]) * seconds);
      velocity[2] = drag * (velocity[2] + (9.81 * z * y + drive[1]) * seconds);
      const cap = Math.min(1, .083 / Math.max(.00001, Math.hypot(velocity[0], velocity[2])));
      velocity[0] *= cap;
      velocity[2] *= cap;
    }
    drop.x += velocity[0] * seconds;
    drop.z += velocity[2] * seconds;
    const below = sampleRunoffSurface(tree, drop.x, drop.z, oldHeight + (drop.airborne ? .00005 : Math.max(.001, radius)));
    const supported = below && below.height >= oldHeight - Math.max(.00085, radius);
    if (!drop.airborne && !supported) {
      drop.hold = rimDelay?.(drop) ?? 0;
      if (drop.hold > 0) {
        drop.x -= velocity[0] * seconds;
        drop.z -= velocity[2] * seconds;
        return true;
      }
      drop.airborne = true;
      onDetach?.(drop);
    }
    if (drop.airborne) {
      drop.y += seconds * (velocity[1] - 4.905 * seconds);
      velocity[1] -= 9.81 * seconds;
      if (!below || below.height < level || drop.y > below.height) {
        if (drop.y > level) return true;
        const fraction = Math.max(0, Math.min(1, (oldHeight - level) / Math.max(1e-9, oldHeight - drop.y)));
        drop.x -= (1 - fraction) * seconds * velocity[0];
        drop.z -= (1 - fraction) * seconds * velocity[2];
        drop.y = level;
        onLand?.(drop);
        return false;
      }
    }
    if (drop.surface !== below.surface) onTransfer?.(drop, below.surface);
    drop.y = below.height;
    drop.surface = below.surface;
    drop.normal = below.normal;
    drop.airborne = false;
    velocity[1] = 0;
    return true;
  }
  function advance(seconds) {
    boundedNumber(seconds, 'seconds', 0, 1, .016);
    const steps = Math.ceil(seconds * 192);
    for (let j = 0; j < steps; j++) {
      for (let i = drops.length - 1; i >= 0; i--) {
        if (!advanceDrop(drops[i], seconds / steps)) drops.splice(i, 1);
      }
    }
    // Coalescence conserves volume and tangential momentum.
    for (let i = drops.length - 1; i > 0; i--) {
      const a = drops[i];
      if (a.airborne || a.hold > 0) continue;
      for (let j = 0; j < i; j++) {
        const b = drops[j];
        if (b.airborne || b.hold > 0 || a.surface !== b.surface) continue;
        const distance = (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
        if (distance > (a.radius + b.radius) ** 2) continue;
        const mass = a.radius ** 3 + b.radius ** 3;
        const fraction = a.radius ** 3 / mass;
        for (let k = 0; k < 3; k++) b.velocity[k] += (a.velocity[k] - b.velocity[k]) * fraction;
        b.radius = Math.cbrt(mass);
        drops.splice(i, 1);
        break;
      }
    }
  }
  return { drops, deposit, advance, reset() { drops.length = 0; } };
}
