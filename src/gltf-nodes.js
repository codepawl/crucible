import { mat4, quat } from 'gl-matrix';

/** A fixed-size vector of doubles that reads and writes plain arrays. */
export class TransformVector {
  constructor(values) {
    this.values = values;
  }

  toArray() {
    return [...this.values];
  }

  fromArray(array, offset = 0) {
    for (let index = 0; index < this.values.length; index++) this.values[index] = array[offset + index];
    return this;
  }
}

/** A column-major 4x4 matrix with double precision, the shape the glTF import reads. */
export class Matrix4 {
  constructor() {
    this.elements = mat4.identity(new Float64Array(16));
  }

  fromArray(array, offset = 0) {
    for (let index = 0; index < 16; index++) this.elements[index] = array[offset + index];
    return this;
  }

  copy(other) {
    this.elements.set(other.elements);
    return this;
  }

  multiplyMatrices(left, right) {
    mat4.multiply(this.elements, left.elements, right.elements);
    return this;
  }

  determinant() {
    return mat4.determinant(this.elements);
  }

  compose(position, rotation, scale) {
    mat4.fromRotationTranslationScale(this.elements, rotation.values, position.values, scale.values);
    return this;
  }

  /** Split into translation, rotation and scale. A reflection goes into the X scale, as three.js does. */
  decompose(position, rotation, scale) {
    const matrixElements = this.elements;
    let scaleX = Math.hypot(matrixElements[0], matrixElements[1], matrixElements[2]);
    const scaleY = Math.hypot(matrixElements[4], matrixElements[5], matrixElements[6]);
    const scaleZ = Math.hypot(matrixElements[8], matrixElements[9], matrixElements[10]);
    if (this.determinant() < 0) scaleX = -scaleX;
    position.fromArray([matrixElements[12], matrixElements[13], matrixElements[14]]);
    const rotationMatrix = new Float64Array(16);
    rotationMatrix[15] = 1;
    for (let row = 0; row < 3; row++) {
      rotationMatrix[row] = matrixElements[row] / scaleX;
      rotationMatrix[4 + row] = matrixElements[4 + row] / scaleY;
      rotationMatrix[8 + row] = matrixElements[8 + row] / scaleZ;
    }
    rotation.fromArray(quat.normalize(new Float64Array(4), mat4.getRotation(new Float64Array(4), rotationMatrix)));
    scale.fromArray([scaleX, scaleY, scaleZ]);
    return this;
  }
}

let nextNodeId = 1;

/** One decoded glTF node or mesh primitive, with just the transform and mesh fields the import reads. */
export class SceneNode {
  constructor() {
    this.uuid = `node-uuid-${nextNodeId++}`;
    this.name = '';
    this.parent = null;
    this.children = [];
    this.position = new TransformVector([0, 0, 0]);
    this.quaternion = new TransformVector([0, 0, 0, 1]);
    this.scale = new TransformVector([1, 1, 1]);
    this.matrix = new Matrix4();
    this.matrixWorld = new Matrix4();
    this.matrixAutoUpdate = true;
    this.matrixWorldNeedsUpdate = false;
    this.association = {};
  }

  add(child) {
    child.parent = this;
    this.children.push(child);
  }

  traverse(visit) {
    visit(this);
    for (const child of this.children) child.traverse(visit);
  }

  updateMatrix() {
    this.matrix.compose(this.position, this.quaternion, this.scale);
    this.matrixWorldNeedsUpdate = true;
  }

  updateMatrixWorld() {
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (this.parent) this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    else this.matrixWorld.copy(this.matrix);
    this.matrixWorldNeedsUpdate = false;
    for (const child of this.children) child.updateMatrixWorld();
  }

  getMatrixAt(index, target) {
    return target.fromArray(this.instanceMatrices, index * 16);
  }
}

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
