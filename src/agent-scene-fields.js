import { LARGE_SCENE } from './large-scene.js';
import { invalidField, rejectThreeObject, withFieldPrefix } from './field-error.js';

export function knownKeys(value, allowed, label) {
  rejectThreeObject(value, label);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidField(label, value, 'an object, such as {}', TypeError);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw invalidField(`${label}.${key}`, value[key], `one of the fields ${allowed.join(', ')}; remove ${key}`, TypeError);
    }
  }
}

export function finite(value, label) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw invalidField(label, value, 'a finite number that fits Float32, such as 0.5', TypeError);
  }
  return value;
}

export function vector(value, length, label) {
  rejectThreeObject(value, label);
  if (!Array.isArray(value) || value.length !== length) {
    const example = `[${Array.from({ length }, (_, index) => (index === length - 1 && length === 4 ? 1 : 0)).join(', ')}]`;
    throw invalidField(label, value, `an array of ${length} numbers, such as ${example}`, TypeError);
  }
  return value.map((component, index) => finite(component, `${label}[${index}]`));
}

export function defaultValue(value, fallback) {
  return value === undefined ? fallback : value;
}

export function integer(value, minimum, maximum, label) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw invalidField(label, value, `a whole number from ${minimum} to ${maximum}, such as ${minimum}`);
  }
  return value;
}

export function unitRange(value, label) {
  finite(value, label);
  if (value < 0 || value > 1) {
    throw invalidField(label, value, 'a number from 0 to 1, such as 0.5');
  }
  return value;
}

export function optionalBoolean(value, label, fallback) {
  if (value !== undefined && typeof value !== 'boolean') {
    throw invalidField(label, value, 'true or false', TypeError);
  }
  return value === undefined ? fallback : value;
}

export function identifier(value, label = 'id') {
  rejectThreeObject(value, label);
  if (typeof value !== 'string' || !value.trim() || value.length > 128) {
    throw invalidField(label, value, 'a string of 1 to 128 characters, such as "wall-left"', TypeError);
  }
  return value;
}

export function assertRemovedResourcesUnused(candidate, removals, removalFields) {
  for (const { type, id } of removals) {
    const kind = type.slice(7);
    const users = candidate.nodes.filter(node => node[kind] === id).map(node => node.id);
    if (users.length > 0 && !candidate[removalFields[type]].some(record => record.id === id)) {
      const more = users.length > 8 ? ` and ${users.length - 8} more` : '';
      throw invalidField('id', id, `${kind} ${id} is used by nodes ${users.slice(0, 8).join(', ')}${more}; set-node them to another ${kind} or remove-node them first`);
    }
  }
}

export function requireChange(namesAField, operation, acceptedFields) {
  if (!namesAField) {
    throw invalidField('operation', operation, `${operation.type} with at least one field to change: ${acceptedFields.join(', ')}`);
  }
}

// A recipe material's pattern null means not set, the same as set-material pattern null, which clears it.
export function withoutNullPattern(material) {
  if (material.pattern !== null) return material;
  const { pattern: _nullPattern, ...withoutPattern } = material;
  return withoutPattern;
}

// set-material null clears a field back to not set, so a block such as pattern or wear can be removed again.
export function assignOperationField(target, operation, field) {
  if (!Object.hasOwn(operation, field)) return;
  if (operation.type === 'set-material' && operation[field] === null) {
    delete target[field];
    return;
  }
  target[field] = operation[field];
}

export function resolveLimits(input, defaultLimits, largeScene = false) {
  knownKeys(input, Object.keys(defaultLimits), 'limits');
  const result = { ...defaultLimits, ...input };
  for (const [key, value] of Object.entries(result)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw invalidField(`limits.${key}`, value, 'a positive whole number, such as 1024');
    }
  }
  if (result.maxNodes > 4096) {
    throw new RangeError('maxNodes cannot exceed 4096.');
  }
  if (largeScene === true) {
    result.maxRecipeBytes = LARGE_SCENE.maxRecipeBytes;
    result.maxExpandedNodes = LARGE_SCENE.maxExpandedNodes;
    result.largeScene = true;
  }
  return Object.freeze(result);
}

export function resources(values, maximum, label, validate, { alreadyNormalized = null, isShareable = null } = {}) {
  if (!Array.isArray(values) || values.length > maximum) {
    throw invalidField(label, Array.isArray(values) ? `${values.length} entries` : values, `an array of at most ${maximum} entries, such as []`);
  }
  const seen = new Set();
  return values.map((value, index) => {
    if (alreadyNormalized?.has(value)) {
      if (seen.has(value.id)) {
        throw invalidField(`${label}[${index}].id`, value.id, `an ID no other ${label} entry uses; rename one, or remove the other`);
      }
      seen.add(value.id);
      return value;
    }
    return withFieldPrefix(`${label}[${index}]`, () => {
      rejectThreeObject(value, label);
      identifier(value?.id);
      if (seen.has(value.id)) {
        throw invalidField('id', value.id, `an ID no other ${label} entry uses; rename one, or remove the other`);
      }
      seen.add(value.id);
      const normalized = validate(value);
      if (alreadyNormalized && isShareable(normalized)) alreadyNormalized.add(normalized);
      return normalized;
    });
  });
}

const MAXIMUM_NODE_PROPERTIES = 32;
const MAXIMUM_PROPERTY_KEY_LENGTH = 64;
const MAXIMUM_PROPERTY_STRING_LENGTH = 256;
const MAXIMUM_PROPERTY_VECTOR_LENGTH = 16;

export function normalizeNodeProperties(value, normalizeLockedAxes) {
  if (value === null) return undefined;
  rejectThreeObject(value, 'properties');
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidField('properties', value, 'a plain object of at most 32 custom properties, such as { "weight": 2.5, "tag": "hero" }', TypeError);
  }
  const entries = Object.entries(value);
  if (entries.length > MAXIMUM_NODE_PROPERTIES) throw invalidField('properties', `${entries.length} properties`, `at most ${MAXIMUM_NODE_PROPERTIES} custom properties per node`, RangeError);
  const normalized = {};
  for (const [key, item] of entries) {
    if (key.length === 0 || key.length > MAXIMUM_PROPERTY_KEY_LENGTH) {
      throw invalidField('properties', key, `property names of 1 to ${MAXIMUM_PROPERTY_KEY_LENGTH} characters`, TypeError);
    }
    const field = `properties.${key}`;
    if (key === 'lockedAxes') {
      normalized[key] = normalizeLockedAxes(item);
    } else if (typeof item === 'boolean') {
      normalized[key] = item;
    } else if (typeof item === 'number') {
      normalized[key] = finite(item, field);
    } else if (typeof item === 'string') {
      if (item.length > MAXIMUM_PROPERTY_STRING_LENGTH) {
        throw invalidField(field, `${item.length} characters`, `a string of at most ${MAXIMUM_PROPERTY_STRING_LENGTH} characters`, RangeError);
      }
      normalized[key] = item;
    } else if (Array.isArray(item)) {
      if (item.length > MAXIMUM_PROPERTY_VECTOR_LENGTH) {
        throw invalidField(field, `${item.length} values`, `an array of at most ${MAXIMUM_PROPERTY_VECTOR_LENGTH} finite numbers`, RangeError);
      }
      normalized[key] = item.map((entry, index) => finite(entry, `${field}[${index}]`));
    } else {
      throw invalidField(field, item, 'a finite number, boolean, string (<= 256 chars), or array of <= 16 finite numbers', TypeError);
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}
