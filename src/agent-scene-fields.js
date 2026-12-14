import { invalidField, rejectThreeObject } from './field-error.js';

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
