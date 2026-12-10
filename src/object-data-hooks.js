// The relation solver and the tagged-face reader register here when their modules load, so the object data operators reach them
// without importing modules that the scene loads on demand (a static import would split the MCP server bundle into chunks).
let relationSolver = null;
let taggedFaceReader = null;

export function registerRelationSolver(solve) {
  relationSolver = solve;
}

export function registerTaggedFaceReader(read) {
  taggedFaceReader = read;
}

export function requireRelationSolver() {
  if (!relationSolver) throw new Error('Solving relations needs the relations module: await loadAgentSceneModules(recipe) first; a recipe with relations loads it.');
  return relationSolver;
}

export function requireTaggedFaceReader() {
  if (!taggedFaceReader) throw new Error('Measuring a relation region needs the mesh module: await loadAgentSceneModules(recipe) first; a recipe with a mesh loads it.');
  return taggedFaceReader;
}
