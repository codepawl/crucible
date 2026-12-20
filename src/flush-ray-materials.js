// Keep secondary rays independent of the material bind groups. Store base maps
// once per tree in the same float stream used for both graphics backends.
const MAX_TEXELS = 1048576;

function readPixels(image, width, height) {
  if (ArrayBuffer.isView(image.data) && image.data.length === width * height * 4) return image.data;
  if (!globalThis.OffscreenCanvas) return null;
  try {
    const context = new OffscreenCanvas(width, height).getContext('2d');
    context.drawImage(image, 0, 0, width, height);
    return context.getImageData(0, 0, width, height).data;
  } catch {
    return null;
  }
}

function linearChannel(value) {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function rayMaterials() {
  const maps = new Map();
  const channels = [];
  let texels = 0;
  function texture(descriptor) {
    if (!descriptor) return null;
    if (maps.has(descriptor)) return maps.get(descriptor);
    maps.set(descriptor, null);
    const source = descriptor.image ?? descriptor;
    const width = source.naturalWidth ?? source.width;
    const height = source.naturalHeight ?? source.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || texels + width * height > MAX_TEXELS) return null;
    const pixels = readPixels(source, width, height);
    if (!pixels) return null;
    const map = { offset: texels, width, height };
    maps.set(descriptor, map);
    const values = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      const row = descriptor.flipY ? height - 1 - y : y;
      for (let x = 0; x < width; x++) {
        for (let channel = 0; channel < 4; channel++) {
          const value = pixels[(row * width + x) * 4 + channel] / 255;
          values[(y * width + x) * 4 + channel] = channel === 3 || descriptor.colorSpace === 'linear' ? value : linearChannel(value);
        }
      }
    }
    texels += width * height;
    channels.push(values);
    return map;
  }
  return {
    texture,
    append(data, start) {
      for (const values of channels) {
        data.set(values, start);
        start += values.length;
      }
    },
    get length() { return 4 * texels; },
  };
}

export function triangleMaterial(view, face, map, clip) {
  const { source: { material, castShadow }, geometry: { indices, uvs } } = view;
  const record = new Float32Array(12);
  record[0] = material.metallic ?? 0;
  record[1] = material.roughness ?? 0.5;
  record[2] = castShadow === false ? -clip : clip;
  if (map && uvs) {
    record[3] = map.offset;
    record[4] = map.width;
    record[5] = map.height;
    for (let corner = 0; corner < 3; corner++) {
      const index = 2 * indices[face + corner];
      record[6 + 2 * corner] = uvs[index];
      record[7 + 2 * corner] = uvs[index + 1];
    }
  }
  return record;
}
