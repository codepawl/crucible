// Path convention for the scene branches sidecar file. Standalone so published bin/ CLIs and src/ share one implementation.

export const BRANCHES_FILE_ENVIRONMENT_VARIABLE = 'CRUCIBLE_BRANCHES_FILE';

export function branchesFilePathFor(sceneFilePath) {
  return `${sceneFilePath}.branches.json`;
}
