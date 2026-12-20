// TypedArray.set costs more per call than three stores for a single vector.
export function copyVector3(target, offset, source) {
  target[offset] = source[0];
  target[offset + 1] = source[1];
  target[offset + 2] = source[2];
}

// Compare the packed floats, including visibility, material and assembly, after validation.
// No instance upload is needed if every slot of a submitted batch still matches its GPU buffer.
export function commitInstance(data, index, packed) {
  const offset = index * packed.length;
  for (let field = 0; field < packed.length; field++) {
    if (!Object.is(data[offset + field], packed[field])) {
      data.set(packed, offset);
      return true;
    }
  }
  return false;
}
