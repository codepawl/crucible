// Sorts the file names of one downloaded texture set into the map each one is. Pure: names in, a plan out, the same plan for any order.
// A name that does not say what it is stays in `unknown`, so nothing lands in a wrong slot.

const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp|tga|tiff?|bmp|exr|hdr)$/i;

const KIND_WORDS = Object.freeze({
  baseColor: ['basecolor', 'basecolour', 'albedo', 'diffuse', 'diff', 'col', 'color', 'colour'],
  normal: ['normal', 'nor', 'nrm', 'norm'],
  roughness: ['roughness', 'rough', 'rgh'],
  metallic: ['metallic', 'metalness', 'metal', 'mtl'],
  ambientOcclusion: ['ao', 'ambientocclusion', 'occlusion'],
  height: ['height', 'displacement', 'disp'],
  emission: ['emission', 'emissive', 'emit'],
  opacity: ['opacity', 'alpha'],
  packed: ['arm', 'orm'],
});
const OPENGL_WORDS = Object.freeze(['gl', 'opengl']);
const DIRECTX_WORDS = Object.freeze(['dx', 'directx']);

/** The map kinds a recipe material can hold, in the order a result lists them. */
export const SUPPORTED_TEXTURE_SET_KINDS = Object.freeze(['baseColor', 'normal', 'roughness', 'metallic', 'ambientOcclusion', 'height']);

const UNSUPPORTED_REASONS = Object.freeze({
  emission: 'a material has no emission image slot yet',
  opacity: 'a material has no opacity image slot yet',
  packed: 'a packed occlusion, roughness and metallic image has no slot; a material takes each of those as its own image',
});

function nameWords(fileName) {
  const stem = fileName.replace(/^.*[\\/]/, '').replace(IMAGE_EXTENSION, '');
  return stem.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function kindOfWord(word) {
  return Object.keys(KIND_WORDS).find(kind => KIND_WORDS[kind].includes(word)) ?? null;
}

// The last word that names a kind wins, so "metal_plate_rough" is a roughness map; two words glued ("ambient occlusion") count as one.
function kindOfName(words) {
  for (let index = words.length - 1; index >= 0; index -= 1) {
    const joined = index > 0 ? kindOfWord(words[index - 1] + words[index]) : null;
    const kind = joined ?? kindOfWord(words[index]);
    if (kind) return kind;
  }
  return null;
}

function isDirectXNormal(words) {
  return words.some(word => DIRECTX_WORDS.includes(word)) && !words.some(word => OPENGL_WORDS.includes(word));
}

function byName(left, right) {
  if (left.fileName < right.fileName) return -1;
  return left.fileName > right.fileName ? 1 : 0;
}

function pickKept(kind, candidates) {
  const sorted = [...candidates].sort(byName);
  if (kind !== 'normal') return sorted[0];
  return sorted.find(candidate => !candidate.directX) ?? sorted[0];
}

function conflictReason(kind, kept, skipped) {
  if (kind === 'normal' && skipped.directX && !kept.directX) {
    return `an OpenGL normal map (${kept.fileName}) is used; this DirectX one is left out`;
  }
  return `${kept.fileName} already fills the ${kind} map`;
}

/**
 * Classifies the file names of a texture set. Returns `{ assigned, unknown, conflicts }`: `assigned` maps each supported kind
 * (baseColor, normal, roughness, metallic, ambientOcclusion, height) to one file name; `unknown` lists `{ fileName, reason }` for
 * names that say nothing or name a map a material cannot hold; `conflicts` lists `{ fileName, kind, reason }` for extra files of a
 * kind (the first in sorted order is kept, and an OpenGL normal map beats a DirectX one). The result does not depend on input order.
 */
export function classifyTextureSet(fileNames) {
  if (!Array.isArray(fileNames) || fileNames.some(name => typeof name !== 'string')) {
    throw new TypeError('classifyTextureSet needs an array of file names, such as ["rock_basecolor.png", "rock_normal.png"].');
  }
  const assigned = {};
  const unknown = [];
  const conflicts = [];
  const candidatesByKind = new Map();
  for (const fileName of [...new Set(fileNames)].sort()) {
    const words = nameWords(fileName);
    const kind = kindOfName(words);
    if (kind === null) {
      unknown.push({ fileName, reason: 'the name has no map word such as basecolor, normal, roughness, metallic, ao or height' });
    } else if (UNSUPPORTED_REASONS[kind]) {
      unknown.push({ fileName, reason: UNSUPPORTED_REASONS[kind] });
    } else {
      if (!candidatesByKind.has(kind)) candidatesByKind.set(kind, []);
      candidatesByKind.get(kind).push({ fileName, directX: kind === 'normal' && isDirectXNormal(words) });
    }
  }
  for (const kind of SUPPORTED_TEXTURE_SET_KINDS) {
    const candidates = candidatesByKind.get(kind);
    if (!candidates) continue;
    const kept = pickKept(kind, candidates);
    assigned[kind] = kept.fileName;
    for (const skipped of candidates.filter(candidate => candidate !== kept).sort(byName)) {
      conflicts.push({ fileName: skipped.fileName, kind, reason: conflictReason(kind, kept, skipped) });
    }
  }
  return { assigned, unknown, conflicts };
}
