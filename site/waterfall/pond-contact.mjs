import { createSurfaceFilm } from '../../src/glaze-webgpu-surface-film.js';
import { createSurfaceRunoff } from '../../src/glaze-webgpu-surface-runoff.js';
import { mat4, vec3 } from 'gl-matrix';
import { sphere } from '../../src/geometry.js';
import { createSplashFloat } from '../../src/glaze-webgpu-splash-contact.js';
import { buildTree } from './pond-rays.mjs';
export function gardenContacts(device, life) {
  const stem = life.parts.findIndex((part) => part.name === 'lily-stem');
  const groups = [life.parts.slice(0, stem), life.parts.slice(stem).filter((part) => part.label.startsWith('lily-'))];
  const transforms = groups.map((parts) => new Set(parts.map((part) => part.matrix)));
  const pads = groups.map((parts) => parts.find((part) => part.geometry.positions.length === 7257 * 3));
  const targets = life.parts.filter(
    (part) => part.label.startsWith('reed-frog-') || pads.includes(part) || part.geometry.positions.length === 589 * 3,
  );
  const tree = buildTree(targets);
  for (const { at, part } of tree.moving) tree.data[at + 3] = targets.indexOf(part);
  const obstacles = device.createBuffer({
    size: tree.data.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const springs = [createSplashFloat(0.044, 4.8, 0.34), createSplashFloat(0.027, 5.7, 0.4)];
  const geometry = sphere(10, 7);
  const beads = Array.from(
    {
      length: 224,
    },
    () => ({
      geometry,
      matrix: mat4.create(),
      label: 'lily-impact',
      material: {
        color: [1, 1, 1],
      },
    }),
  );
  const zero = {
    skinFilm: 0,
    leafFilm: 0,
    frog: 0,
    pad: 0,
    flower: 0,
    peak: 0,
    slide: 0,
    toLeaf: 0,
    rim: 0,
    ripples: 0,
    chain: 0,
    live: 0,
    largest: 0,
  };
  const stats = {
    ...zero,
  };
  const films = new Map();
  function moveFilm(part, positions) {
    const { geometry, matrix } = part;
    const local = geometry.positions;
    for (let i = 0; i < positions.length; i += 3) {
      const x = local[i];
      const y = local[i + 1];
      const z = local[i + 2];
      for (let axis = 0; axis < 3; axis++)
        positions[i + axis] = matrix[axis] * x + matrix[axis + 4] * y + matrix[axis + 8] * z + matrix[axis + 12];
    }
  }
  function coat(part, point, radius, fraction) {
    if (!pads.includes(part) && !part.label.startsWith('reed-frog-')) return radius;
    if (!films.has(part)) {
      const positions = new Float32Array(part.geometry.positions.length);
      moveFilm(part, positions);
      const film = createSurfaceFilm({
        positions,
        indices: part.geometry.indices,
        wetting: pads.includes(part) ? 0.28 : 0.89,
        capacity: pads.includes(part) ? 0.000027 : 0.000065,
        evaporation: 0.000002,
      });
      films.set(part, {
        positions,
        film,
      });
      part.filmDepth = film.depth;
    }
    const { film } = films.get(part);
    const volume = ((4 * Math.PI) / 3) * radius ** 3;
    const excess = film.deposit(
      point,
      volume * fraction,
      Math.max(0.0016, radius * (pads.includes(part) ? 2.25 : 3.2)),
    );
    return radius * Math.cbrt(1 - fraction + excess / volume);
  }
  const runoff = createSurfaceRunoff({
    tree: tree.data,
    level: 0.142,
    viscosity: 0.001,
    surfaceTension: 0.072,
    wetting: (drop) => (pads.includes(targets[drop.surface]) ? 0.55 : 0.86),
    acceleration(drop) {
      const part = targets[drop.surface];
      if (!pads.includes(part)) return [0, 0];
      const dx = drop.x - part.matrix[12],
        dz = drop.z - part.matrix[14];
      const gain = 0.215 / Math.max(0.003, Math.hypot(dx, dz));
      return [dx * gain, dz * gain];
    },
    onTransfer(drop, next) {
      if (pads.includes(targets[next]) && targets[drop.source].label.startsWith('reed-frog-') && !drop.transferred) {
        stats.toLeaf++;
        drop.transferred = true;
      }
    },
    onDetach(drop) {
      if (pads.includes(targets[drop.surface])) {
        stats.rim++;
        drop.leftLeaf = true;
      }
    },
    onLand(drop) {
      if (!drop.leftLeaf) return;
      const energy = Math.min(3, 1.05 * (drop.radius / 0.001) ** 2 * Math.max(0.35, -drop.velocity[1] / 0.19));
      if (emit(drop.x, drop.z, energy)) {
        stats.ripples++;
        if (drop.transferred) stats.chain++;
      }
    },
  });
  let emit;
  const drops = runoff.drops;
  function reset() {
    runoff.reset();
    for (const { film } of films.values()) film.reset();
    for (const spring of springs) spring.reset();
    Object.assign(stats, zero);
  }
  function pose(time) {
    life.seek(time);
    for (let i = 0; i < groups.length; i++) {
      const center = pads[i].matrix.slice(12, 15);
      const { height, pitch, roll } = springs[i].advance(0);
      const limit = (x) => 0.012 * Math.tanh(x / 0.012);
      const y = 0.00035 * Math.tanh(height / 0.00035);
      const turn = mat4.fromTranslation(mat4.create(), [center[0], center[1] + y, center[2]]);
      mat4.rotateZ(turn, turn, limit(roll));
      mat4.rotateX(turn, turn, limit(pitch));
      mat4.translate(turn, turn, vec3.negate([], center));
      for (const matrix of transforms[i]) mat4.multiply(matrix, turn, matrix);
      if (i === 0) stats.peak = Math.max(stats.peak, Math.abs(y) + 0.044 * Math.hypot(limit(pitch), limit(roll)));
    }
  }
  function prepare(time, ripple, dt) {
    emit = ripple;
    pose(time);
    tree.refit(time);
    for (const [part, { positions }] of films) moveFilm(part, positions);
    for (const drop of drops) {
      if (drop.airborne || !drop.local) continue;
      const point = vec3.transformMat4([], drop.local, targets[drop.surface].matrix);
      drop.x = point[0];
      drop.y = point[1];
      drop.z = point[2];
    }
    for (let i = drops.length - 1; i >= 0; i--) {
      const drop = drops[i],
        part = targets[drop.surface];
      if (!drop.airborne && !pads.includes(part) && !part.label.startsWith('reed-frog-') && drop.age > 0.25)
        drops.splice(i, 1);
    }
    runoff.advance(dt);
    device.queue.writeBuffer(obstacles, 0, tree.data);
  }
  function respond(hits, dt) {
    for (const hit of hits) {
      const part = targets[hit.surface];
      const frog = part.label.startsWith('reed-frog-');
      const index = groups[0].includes(part) ? 0 : 1;
      stats[frog ? 'frog' : pads.includes(part) ? 'pad' : 'flower']++;
      const center = pads[index].matrix.slice(12, 15);
      const strength = Math.min(1.4, Math.abs(hit.velocity[1])) * (hit.radius / 0.001) ** 3;
      const kick = 0.0025 * Math.min(2.2, strength) * (frog ? 0.27 : 1) * Math.sign(-hit.velocity[1]);
      springs[index].strike(hit.position[0] - center[0], hit.position[2] - center[2], kick);
      const tiny = hit.radius < 0.00066 || hit.normal[1] < -0.05;
      const radius = coat(part, hit.position, hit.radius, tiny ? 1 : frog ? 0.19 : 0.075);
      if (radius < 0.00008 || (tiny && !frog && !pads.includes(part))) continue;
      const bead = runoff.deposit({
        ...hit,
        radius,
      });
      if (hit.normal[1] < -0.05) bead.airborne = true;
      bead.start = [bead.x, bead.z];
    }
    stats.live = drops.length;
    for (const drop of drops) {
      stats.largest = Math.max(stats.largest, drop.radius);
      if (drop.airborne) continue;
      if (
        !drop.moved &&
        targets[drop.source].label.startsWith('reed-frog-') &&
        Math.hypot(drop.x - drop.start[0], drop.z - drop.start[1]) > 0.002
      ) {
        stats.slide++;
        drop.moved = true;
      }
      if (drop.age > 0 && drop.radius > 0.00035) {
        const distance = dt * Math.hypot(drop.velocity[0], drop.velocity[2]);
        drop.radius = coat(
          targets[drop.surface],
          [drop.x, drop.y, drop.z],
          drop.radius,
          Math.min(0.085, distance * 19),
        );
      }
      const inverse = mat4.invert([], targets[drop.surface].matrix);
      drop.local = vec3.transformMat4([], [drop.x, drop.y, drop.z], inverse);
    }
    stats.skinFilm = stats.leafFilm = 0;
    for (const [part, { film }] of films) {
      film.advance(dt);
      stats[pads.includes(part) ? 'leafFilm' : 'skinFilm'] += film.volume * 1e9;
    }
    for (const spring of springs) spring.advance(dt);
  }
  function display(time) {
    pose(time);
    for (let i = 0; i < beads.length; i++) {
      const drop = drops[i],
        matrix = beads[i].matrix;
      if (!drop) {
        mat4.fromTranslation(matrix, [0, -5, 0]);
        continue;
      }
      const center = drop.airborne
        ? [drop.x, drop.y, drop.z]
        : vec3.transformMat4([], drop.local, targets[drop.surface].matrix);
      const radius = drop.radius * 0.86;
      const normal = drop.airborne ? [0, 1, 0] : drop.normal;
      vec3.scaleAndAdd(center, center, normal, (drop.airborne ? 1 : 0.38) * radius);
      const stretch =
        drop.hold > 0 || drop.airborne ? 1 : 1 + Math.min(0.28, Math.hypot(drop.velocity[0], drop.velocity[2]) * 3);
      const height =
        Math.max(0.6, Math.min(1.54, 1 - drop.deformation)) * (drop.hold > 0 ? 1.22 : drop.airborne ? 1 : 0.83);
      mat4.fromTranslation(matrix, center);
      mat4.rotateY(matrix, matrix, Math.atan2(-drop.velocity[2], drop.velocity[0]));
      mat4.scale(matrix, matrix, [
        radius * Math.sqrt(stretch / height),
        radius * height,
        radius / Math.sqrt(stretch * height),
      ]);
    }
  }
  return {
    prepare,
    respond,
    display,
    beads,
    obstacles,
    reset,
    stats,
  };
}
