import { vec3 } from 'gl-matrix';

// Cosine-weighted hemisphere samples estimate incident diffuse light from
// emissive geometry. Cache in world space so a camera move cannot smear it.
export function diffuseHistory(triangles, media, accurate) {
  if (triangles.length > 1024 || !triangles.some(t => t[3] || t[7] || t[11])) return null;
  const faces = triangles.map(t => {
    const a = t.subarray(0, 3);
    const ab = vec3.subtract(vec3.create(), t.subarray(4, 7), a);
    const ac = vec3.subtract(vec3.create(), t.subarray(8, 11), a);
    const centre = vec3.add(vec3.create(), ab, ac);
    vec3.scaleAndAdd(centre, a, centre, 1 / 3);
    const normal = vec3.cross(vec3.create(), ab, ac);
    vec3.normalize(normal, normal);
    const tangent = vec3.normalize(vec3.create(), ab);
    const bitangent = vec3.cross(vec3.create(), normal, tangent);
    return { a, ab, ac, centre, normal, tangent, bitangent, index: -t[15] - 1, emission: [t[3], t[7], t[11]] };
  });
  const receivers = faces.filter(face => !media[face.index * 4]);
  if (!receivers.length) return null;
  const delta = vec3.create();
  const directionCrossEdge = vec3.create();
  const originCrossEdge = vec3.create();
  const direction = vec3.create();
  function incident(receiver) {
    let nearest = Infinity;
    let color;
    for (const face of faces) {
      if (face === receiver) continue;
      vec3.cross(directionCrossEdge, direction, face.ac);
      const determinant = vec3.dot(face.ab, directionCrossEdge);
      if (Math.abs(determinant) < 1e-9) continue;
      vec3.subtract(delta, receiver.centre, face.a);
      const u = vec3.dot(delta, directionCrossEdge) / determinant;
      if (u < 0 || u > 1) continue;
      vec3.cross(originCrossEdge, delta, face.ab);
      const v = vec3.dot(direction, originCrossEdge) / determinant;
      if (v < 0 || u + v > 1) continue;
      const distance = vec3.dot(face.ac, originCrossEdge) / determinant;
      if (distance <= 0.0001 || distance >= nearest) continue;
      nearest = distance;
      color = face.emission;
    }
    return color;
  }
  let cursor = 0;
  const samples = accurate ? 64 : 16;
  const perFrame = Math.min(receivers.length * (accurate ? 8 : 2), Math.floor((accurate ? 65536 : 8192) / faces.length));
  return data => {
    const end = Math.min(cursor + perFrame, receivers.length * samples);
    while (cursor < end) {
      const receiver = receivers[cursor++ % receivers.length];
      const offset = data[6] * 4 + receiver.index * 4;
      const count = ++data[offset + 3];
      const r = Math.sqrt((count * 0.754877666) % 1);
      const angle = count * 2.39996323;
      vec3.scale(direction, receiver.normal, Math.sqrt(1 - r * r));
      vec3.scaleAndAdd(direction, direction, receiver.tangent, r * Math.cos(angle));
      vec3.scaleAndAdd(direction, direction, receiver.bitangent, r * Math.sin(angle));
      const light = incident(receiver);
      for (let i = 0; i < 3; i++) data[offset + i] += ((light?.[i] ?? 0) - data[offset + i]) / count;
    }
    data[8] = cursor;
  };
}
