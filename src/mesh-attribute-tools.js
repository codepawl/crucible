// mesh-attributes.js registers its functions here when it loads, so the on-demand attribute sampling module can call them
// without importing mesh-attributes.js itself: a second importer would make the bundler split that file into its own
// chunk and grow the eager entry. The entry of the library (src/mesh.js) always loads mesh-attributes.js first.

let registered = null;
// A rotation is stored like a colour; its data array is remembered here so the generic convert can refuse it.
const rotationArrays = new WeakSet();

export function registerAttributeTools(tools) {
  registered = tools;
}

export function attributeTools() {
  if (!registered) throw new Error('The attribute functions are not loaded; import src/mesh.js (or src/mesh-attributes.js) before calling this.');
  return registered;
}

export function markRotationData(data) {
  rotationArrays.add(data);
}

export function isRotationData(data) {
  return rotationArrays.has(data);
}
