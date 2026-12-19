// Distances in metres, with Y up. All sampling is stateless so scrubbing a shot is repeatable.
function number(name, value, low, high) {
  if (!Number.isFinite(value) || value < low || value > high) {
    throw new RangeError(`Pond: pass ${name} as a number from ${low} to ${high}.`);
  }
  return value;
}

function coordinate(name, value) {
  return number(name, value, -1e6, 1e6);
}

function smooth(value) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

// A continuous 3D field keeps the cuts aligned across UV seams and adjacent pieces.
function grain(x, y, z, seed) {
  const cellX = Math.floor(x);
  const cellY = Math.floor(y);
  const cellZ = Math.floor(z);
  const u = smooth(x - cellX);
  const v = smooth(y - cellY);
  const w = smooth(z - cellZ);
  function corner(i, j, k) {
    const bits = Math.imul(i, 1597334677) ^ Math.imul(j, 3812015801) ^ Math.imul(k, 2798796415) ^ seed;
    const mixed = Math.imul(bits ^ bits >>> 16, 2246822519);
    return ((mixed ^ mixed >>> 13) >>> 0) / 4294967296;
  }
  function row(j, k) {
    return (1 - u) * corner(cellX, j, k) + u * corner(cellX + 1, j, k);
  }
  function layer(k) {
    return (1 - v) * row(cellY, k) + v * row(cellY + 1, k);
  }
  return (1 - w) * layer(cellZ) + w * layer(cellZ + 1);
}

/** Returns a world-space sampler. Subtract wear along the outward normal before rebuilding normals. */
export function createRockWeathering({ seed = 1, waterLevel = 0, scale = 0.2, erosion = 0.7, fracture = 0.6, moss = 0.5 } = {}) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
    throw new RangeError('createRockWeathering: pass seed as an integer from 0 to 4294967295.');
  }
  coordinate('waterLevel', waterLevel);
  number('scale', scale, 0.001, 10000);
  number('erosion', erosion, 0, 1);
  number('fracture', fracture, 0, 1);
  number('moss', moss, 0, 1);
  return function sampleRock(x, y, z, normalY = 1) {
    const u = coordinate('x', x) / scale;
    const v = coordinate('y', y) / scale;
    const w = coordinate('z', z) / scale;
    number('normalY', normalY, -1, 1);
    const broad = grain(u, v, w, seed);
    const chips = grain(7 * u, 7 * v, 7 * w, seed);
    const level = (y - waterLevel) / scale;
    const wetness = 1 - smooth(level / (0.12 + 0.25 * broad + 0.04 * chips));
    const notch = 1 - smooth(Math.abs(level) * 6);
    const plane = v + 0.38 * u - 0.23 * w + 0.42 * broad + 0.065 * chips;
    const joint = fracture * (1 - smooth(Math.abs(plane - Math.round(plane)) * 12));
    const pits = smooth((chips - 0.62) * 4);
    const wear = scale * erosion * (0.11 * joint + 0.04 * pits + 0.05 * notch * broad);
    const cover = smooth((broad + 0.34 * chips - 0.53) * 3) * smooth(normalY + 0.25);
    return { wear, joint, wetness, moss: moss * cover * smooth(level * 15) };
  };
}

function impact({ x, z, time, amplitude = 0.002, speed = 0.35, width = 0.12, duration = 2 }) {
  return {
    x: coordinate('x', x),
    z: coordinate('z', z),
    time: coordinate('time', time),
    amplitude: number('amplitude', amplitude, -10, 10),
    speed: number('speed', speed, 0.001, 1000),
    width: number('width', width, 0.001, 1000),
    duration: number('duration', duration, 0.001, 3600),
  };
}

/** Prepare once per frame. Each packet has compact support behind the advancing front. */
export function createPondRipples(impacts) {
  if (!Array.isArray(impacts) || impacts.length > 256) {
    throw new RangeError('createPondRipples: pass an array of at most 256 impacts.');
  }
  const events = Array.from(impacts, event => impact(event ?? {}));
  return function atTime(time) {
    coordinate('time', time);
    const rings = [];
    for (const event of events) {
      const age = time - event.time;
      if (age <= 0 || age >= event.duration) continue;
      const radius = age * event.speed;
      const fade = (1 - smooth(age / event.duration)) / Math.sqrt(1 + radius / event.width);
      rings.push({ x: event.x, z: event.z, radius, width: event.width, amplitude: event.amplitude * fade });
    }
    function sample(x, z) {
      coordinate('x', x);
      coordinate('z', z);
      let height = 0;
      let slopeX = 0;
      let slopeZ = 0;
      for (const ring of rings) {
        const dx = x - ring.x;
        const dz = z - ring.z;
        // A rounded distance avoids a singular slope at the impact centre.
        const core = 0.05 * ring.width;
        const distance = Math.sqrt(dx * dx + dz * dz + core * core);
        const phase = (ring.radius + core - distance) / ring.width;
        if (phase <= 0 || phase >= 1) continue;
        const angle = phase * 2 * Math.PI;
        const envelope = 0.5 * (1 - Math.cos(angle));
        height += ring.amplitude * envelope * Math.sin(angle);
        const slope = -Math.PI * ring.amplitude * (Math.cos(angle) - Math.cos(2 * angle)) / (ring.width * distance);
        slopeX += dx * slope;
        slopeZ += dz * slope;
      }
      return { height, slopeX, slopeZ };
    }
    return { rings, sample };
  };
}
