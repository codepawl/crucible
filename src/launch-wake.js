// Launch dimensions and speed match the 5.15 m runabout in the alpine film.
export const LAUNCH_SPEED = 3.25;
export const EDDY_PAIRS = 12;
const interval = 0.52;

// One row per eddy: lateral offset, distance astern, core radius and signed rotation.
// Track the shedding instant instead of stepping an animation clock so seeks are exact.
export function launchEddies(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86400)
    throw new RangeError('Pass elapsed time between 0 and 86400 seconds.');
  const newest = Math.floor(seconds / interval);
  const field = new Float32Array(EDDY_PAIRS * 8);
  for (let pair = 0; pair < EDDY_PAIRS; pair++) {
    const emission = newest - pair;
    const age = seconds - emission * interval;
    const distance = age * LAUNCH_SPEED;
    const radius = Math.sqrt(0.068 + 0.113 * age);
    const fade = Math.min(1, Math.max(0, 5.65 - age) * 2);
    const spin = 2.83 * (1 - Math.exp(-age * 3.4)) * Math.exp(-age * 0.32) * fade;
    for (const side of [-1, 1]) {
      const offset = pair * 8 + (side > 0 ? 4 : 0);
      const wander = Math.sin(emission * 2.47 + side * 0.78);
      field[offset] = side * (0.34 + age * 0.205) + 0.16 * wander;
      field[offset + 1] = distance + 0.321 * side * Math.sin(emission * 1.31);
      field[offset + 2] = radius;
      field[offset + 3] = side * spin * (1 + 0.16 * wander);
    }
  }
  return field;
}
// Solve a damped linear wave equation on the course of a moving hull.
// Store the steady wake in the hull frame, including the signed surface gradient.
export function solveLaunchWake() {
  const width = 256,
    height = 768,
    cell = 0.08,
    dt = 0.021;
  let present = new Float32Array(width * height),
    past = present.slice();
  const coefficient = ((1.64 * dt) / cell) ** 2;
  const damping = Float32Array.from(present, (_, i) => {
    const x = i % width,
      y = Math.floor(i / width);
    return 0.989 - 0.28 * Math.max(0, 1 - Math.min(x, width - 1 - x, y, height - 1 - y) / 28) ** 2;
  });
  const speed = LAUNCH_SPEED;
  for (let frame = 0; frame < 576; frame++) {
    const aft = height - 45 - (speed * dt * frame) / cell;
    const first = Math.max(1, Math.floor(aft) - 98);
    for (let y = first; y < height - 1; y++) {
      for (let i = y * width + 1; i < (y + 1) * width - 1; i++) {
        const level = present[i];
        past[i] =
          level +
          damping[i] * (level - past[i]) +
          coefficient * (present[i + 1] + present[i - 1] + present[i - width] + present[i + width] - 4 * level);
      }
    }
    for (let y = Math.floor(aft) - 65; y <= Math.ceil(aft); y++) {
      const u = ((aft - y) * cell) / 5.15;
      if (u < 0 || u > 1) continue;
      const halfWidth = Math.pow(1 - u ** 3, 0.67);
      for (let x = -13; x <= 13; x++) {
        const index = y * width + x + 128;
        const draft = 0.156 * Math.max(0, 1 - ((x * cell) / (halfWidth + 0.001)) ** 2) * Math.sin(Math.PI * u) ** 0.42;
        past[index] += (-draft - past[index]) * 0.135;
      }
    }
    [past, present] = [present, past];
  }
  const result = new Uint8Array(width * height * 4).fill(128);
  const encode = (value) => Math.min(255, Math.max(0, Math.round(128 + value * 127)));
  for (let i = width + 1; i < present.length - width - 1; i++) {
    result[i * 4] = encode(present[i] * 4);
    result[i * 4 + 1] = encode((present[i + 1] - present[i - 1]) / (2 * cell));
    result[i * 4 + 2] = encode((present[i + width] - present[i - width]) / (2 * cell));
    result[i * 4 + 3] = encode((present[i] - past[i]) / dt);
  }
  return { width, height, result, origin: height - 45 - (speed * dt * 575) / cell };
}
