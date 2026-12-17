// The glTF document side of KTX2 textures (KHR_texture_basisu): which kind each image is, and how a texture points at a KTX2 image.
// It imports nothing, so the MCP bundle and scripts/encode-glb-ktx2.mjs share it.

export const KTX2_EXTENSION = 'KHR_texture_basisu';
const COLOUR_SLOTS = new Set(['baseColorTexture', 'emissiveTexture', 'sheenColorTexture', 'specularColorTexture']);
const NORMAL_SLOTS = new Set(['normalTexture', 'clearcoatNormalTexture']);

function textureSlotsOf(material) {
  const slots = [];
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key.endsWith('Texture') && Number.isInteger(child?.index)) slots.push([key, child.index]);
      else visit(child);
    }
  };
  visit(material);
  return slots;
}

function sourceIndexOf(texture) {
  return texture.extensions?.EXT_texture_webp?.source ?? texture.source;
}

/** The kind of each image index: colour wins over normal, normal over data, as in the mesh_prep toolkit. */
export function imageKindsOf(json) {
  const rank = { colour: 2, normal: 1, data: 0 };
  const kinds = new Map();
  const note = (imageIndex, kind) => {
    if (!kinds.has(imageIndex) || rank[kind] > rank[kinds.get(imageIndex)]) kinds.set(imageIndex, kind);
  };
  for (const texture of json.textures ?? []) {
    const imageIndex = sourceIndexOf(texture);
    if (Number.isInteger(imageIndex)) note(imageIndex, 'data');
  }
  for (const material of json.materials ?? []) {
    for (const [slot, textureIndex] of textureSlotsOf(material)) {
      const imageIndex = sourceIndexOf(json.textures?.[textureIndex] ?? {});
      if (!Number.isInteger(imageIndex)) continue;
      if (COLOUR_SLOTS.has(slot)) note(imageIndex, 'colour');
      else if (NORMAL_SLOTS.has(slot)) note(imageIndex, 'normal');
    }
  }
  return kinds;
}

/** Points every texture of an image in `encodedImages` at it through KHR_texture_basisu and lists the extension as used and required. */
export function declareKtx2Textures(json, encodedImages) {
  for (const texture of json.textures ?? []) {
    const imageIndex = sourceIndexOf(texture);
    if (!encodedImages.has(imageIndex)) continue;
    const { EXT_texture_webp: _webp, ...otherExtensions } = texture.extensions ?? {};
    texture.extensions = { ...otherExtensions, [KTX2_EXTENSION]: { source: imageIndex } };
    delete texture.source;
  }
  const stillUsesWebp = (json.textures ?? []).some(texture => texture.extensions?.EXT_texture_webp);
  for (const listName of ['extensionsUsed', 'extensionsRequired']) {
    const list = new Set(json[listName] ?? []);
    list.add(KTX2_EXTENSION);
    if (!stillUsesWebp) list.delete('EXT_texture_webp');
    json[listName] = [...list];
  }
}
