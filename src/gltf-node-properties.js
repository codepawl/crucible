// The custom properties of a glTF node, read back from the extras the exporter writes (extras.properties). Loaded only when a file has them.
const MAX_NODE_PROPERTIES = 32;
const MAX_PROPERTY_KEY_LENGTH = 64;
const MAX_PROPERTY_STRING_LENGTH = 256;
const MAX_PROPERTY_VECTOR_LENGTH = 16;
// Fields the agent tools own: a file must not lock a node or change which axes it may move on.
const RESERVED_PROPERTY_KEYS = new Set(['locked', 'lockedAxes', '__proto__']);

function isPropertyValue(value) {
  if (typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= MAX_PROPERTY_STRING_LENGTH;
  return Array.isArray(value) && value.length <= MAX_PROPERTY_VECTOR_LENGTH && value.every(entry => typeof entry === 'number' && Number.isFinite(entry));
}

/**
 * The custom properties a node's `extras.properties` carries, in the shape exportGlb writes them, as `{ properties }` or `{}`.
 * Keeps at most 32 entries with names of 1 to 64 characters and values of a finite number, boolean, string of at most 256
 * characters or array of at most 16 finite numbers; anything else, and the reserved lock fields, is dropped.
 */
export function nodePropertiesFromExtras(extras) {
  const authored = extras?.properties;
  if (!authored || typeof authored !== 'object' || Array.isArray(authored)) return {};
  const properties = {};
  let count = 0;
  for (const [key, value] of Object.entries(authored)) {
    if (count >= MAX_NODE_PROPERTIES) break;
    if (key.length === 0 || key.length > MAX_PROPERTY_KEY_LENGTH || RESERVED_PROPERTY_KEYS.has(key) || !isPropertyValue(value)) continue;
    properties[key] = Array.isArray(value) ? [...value] : value;
    count += 1;
  }
  return count ? { properties } : {};
}
