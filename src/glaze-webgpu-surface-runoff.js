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

export function createSurfaceRunoff({ tree, level, acceleration, rimDelay, viscosity = 0, surfaceTension = 0, wetting, onLand, onDetach, onTransfer }) {
  if (!(tree instanceof Float32Array) || tree.length < 8) throw new TypeError('Supply a packed float32 triangle hierarchy.');
  boundedNumber(level, 'level', -1000, 1000, 0);
  boundedNumber(viscosity, 'viscosity', 0, 100, .001);
  boundedNumber(surfaceTension, 'surfaceTension', 0, 10, .072);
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
    const drop = { x, y, z, velocity, radius, normal, surface: hit.surface, source: hit.surface, deformation: 0, rate: 0, age: 0, airborne: false };
    if (surfaceTension) drop.deformation = Math.min(.32, 1000 * radius * speed ** 2 / (12 * surfaceTension));
    drops.push(drop);
    return drop;
  }
  function advanceDrop(drop, seconds) {
    const { velocity, radius } = drop;
    const oldHeight = drop.y;
    drop.age += seconds;
    const damping = 5 * viscosity / (1000 * radius ** 2);
    const stiffness = 8 * surfaceTension / (1000 * radius ** 3);
    const contact = drop.airborne ? 0 : wetting?.(drop) ?? 0;
    boundedNumber(contact, 'wetting', 0, 1, .5);
    if (stiffness > 0) {
      const equilibrium = drop.hold > 0 ? -.32 : Math.min(.25, contact * 1000 * 9.81 * radius ** 2 / surfaceTension);
      oscillate(drop, seconds, stiffness, damping, equilibrium);
    }
    if (drop.hold > 0) {
      drop.hold -= seconds;
      if (drop.hold > 0) return true;
      drop.airborne = true;
      onDetach?.(drop);
    }
    if (!drop.airborne) {
      const [x, y, z] = drop.normal;
      const drive = acceleration?.(drop) ?? [0, 0];
      const drag = Math.exp(-seconds * (5 + damping * contact));
      velocity[0] = drag * (velocity[0] + (9.81 * x * y + drive[0]) * seconds);
      velocity[2] = drag * (velocity[2] + (9.81 * z * y + drive[1]) * seconds);
      const speed = Math.max(.00001, Math.hypot(velocity[0], velocity[2]));
      const pinning = 1.5 * surfaceTension * contact * .006 / (Math.PI * 1000 * radius ** 2);
      const cap = Math.max(0, Math.min(.083, speed - pinning * seconds)) / speed;
      velocity[0] *= cap;
      velocity[2] *= cap;
    }
    drop.x += velocity[0] * seconds;
    drop.z += velocity[2] * seconds;
    const below = sampleRunoffSurface(tree, drop.x, drop.z, oldHeight + (drop.airborne ? .00005 : Math.max(.001, radius)));
    const supported = below && below.height >= oldHeight - Math.max(.00085, radius);
    if (!drop.airborne && !supported) {
      const capillaryTime = stiffness ? Math.sqrt(8 / stiffness) : 0;
      const relaxation = surfaceTension ? 3 * viscosity * radius / surfaceTension : 0;
      drop.hold = rimDelay?.(drop) ?? contact * (8 * capillaryTime + relaxation);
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
        if (surfaceTension) b.deformation = Math.min(.35, b.deformation + fraction * (1 - fraction));
        drops.splice(i, 1);
        break;
      }
    }
  }
  return { drops, deposit, advance, reset() { drops.length = 0; } };
}

// Exact damped quadrupole step avoids aliasing the restoring force at submillimetre radii.
function oscillate(drop, seconds, stiffness, damping, equilibrium) {
  const displacement = drop.deformation - equilibrium;
  const discriminant = stiffness - damping ** 2;
  const frequency = Math.sqrt(Math.abs(discriminant));
  let cosine;
  let sine;
  if (discriminant >= 0) {
    const decay = Math.exp(-damping * seconds);
    cosine = decay * Math.cos(frequency * seconds);
    sine = decay * (frequency ? Math.sin(frequency * seconds) / frequency : seconds);
  } else {
    const slow = Math.exp((-damping + frequency) * seconds);
    const fast = Math.exp((-damping - frequency) * seconds);
    cosine = .5 * (slow + fast);
    sine = .5 * (slow - fast) / frequency;
  }
  drop.deformation = equilibrium + displacement * cosine + (drop.rate + damping * displacement) * sine;
  drop.rate = drop.rate * cosine - (stiffness * displacement + damping * drop.rate) * sine;
}
