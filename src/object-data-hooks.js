// The relation solver and the tagged-face reader register here when their modules load, so the object data operators reach them
// without importing modules that the scene loads on demand (a static import would split the MCP server bundle into chunks).
let relationSolver = null;
let taggedFaceReader = null;
let v2ConstraintSolver = null;

export function registerRelationSolver(solve) {
  relationSolver = solve;
}

export function registerTaggedFaceReader(read) {
  taggedFaceReader = read;
}

export function registerV2ConstraintSolver(solve) {
  v2ConstraintSolver = solve;
}

export function requireRelationSolver() {
  if (!relationSolver) throw new Error('Solving relations needs the relations module: await loadAgentSceneModules(recipe) first; a recipe with relations loads it.');
  return relationSolver;
}

export function requireTaggedFaceReader() {
  if (!taggedFaceReader) throw new Error('Measuring a relation region needs the mesh module: await loadAgentSceneModules(recipe) first; a recipe with a mesh loads it.');
  return taggedFaceReader;
}

export function requireV2ConstraintSolver() {
  if (!v2ConstraintSolver) throw new Error('Solving v2 constraints needs the sceneV2 module: await loadAgentSceneModules(recipe) first; a schemaVersion 2 recipe loads it.');
  return v2ConstraintSolver;
}
