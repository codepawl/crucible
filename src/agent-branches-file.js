// The branches an agent holds live in the scene server's memory. This file mirrors them next to the scene file as
// `<scene file name>.branches.json`, so a host that shows the scene (Studio) can list the variants. Node only.

import { rename, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { BRANCH_LIMITS } from './agent-branches.js';

export const BRANCHES_FILE_FORMAT = 'crucible.branches';
export const BRANCHES_FILE_LIMITS = Object.freeze({ maximumBytes: 8 * 1024 * 1024 });
export const BRANCHES_FILE_ENVIRONMENT_VARIABLE = 'CRUCIBLE_BRANCHES_FILE';

export function branchesFilePathFor(sceneFilePath) {
  return `${sceneFilePath}.branches.json`;
}

/** Write the branches atomically, or remove the file when there are none. */
export async function writeBranchesFile(filePath, { baseKey, branches }) {
  if (!filePath) return;
  if (!branches.length) {
    await rm(filePath, { force: true });
    return;
  }
  const document = { format: BRANCHES_FILE_FORMAT, schemaVersion: 1, baseKey, branches: branches.slice(0, BRANCH_LIMITS.maximumBranches) };
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(document));
  await rename(temporaryPath, filePath);
}

/** Mirror the session's current branches. `names` come from the session; recipes are read through `readBranch`. */
export async function syncBranchesFile(filePath, names, readBranch) {
  if (!filePath) return;
  const branches = [];
  let baseKey = null;
  for (const name of names) {
    const branch = await readBranch(name);
    baseKey ??= branch.baseKey ?? null;
    branches.push({ name, recipe: branch.recipe, ...(branch.stale ? { stale: true } : {}) });
  }
  await writeBranchesFile(filePath, { baseKey, branches });
}

function ignored(notice) {
  return { branches: [], baseKey: null, notice };
}

/** Read and check a branches file. Never throws: a missing file is no branches, a bad one comes back with a notice. */
export async function readBranchesFile(filePath, { validateRecipe = null } = {}) {
  let size;
  try {
    size = (await stat(filePath)).size;
  } catch {
    return { branches: [], baseKey: null, notice: null };
  }
  if (size > BRANCHES_FILE_LIMITS.maximumBytes) {
    return ignored(`The branches file is ${size} bytes, over the ${BRANCHES_FILE_LIMITS.maximumBytes} byte limit, so the variants were ignored.`);
  }
  let document;
  try {
    document = JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    return ignored(`The branches file is not valid JSON (${error.message}), so the variants were ignored.`);
  }
  if (document?.format !== BRANCHES_FILE_FORMAT || document.schemaVersion !== 1 || !Array.isArray(document.branches)) {
    return ignored(`The branches file is not a ${BRANCHES_FILE_FORMAT} version 1 document, so the variants were ignored.`);
  }
  if (document.branches.length > BRANCH_LIMITS.maximumBranches) {
    return ignored(`The branches file lists ${document.branches.length} branches, over the limit of ${BRANCH_LIMITS.maximumBranches}, so the variants were ignored.`);
  }
  const branches = [];
  for (const entry of document.branches) {
    try {
      if (typeof entry?.name !== 'string' || !entry.recipe || typeof entry.recipe !== 'object') throw new TypeError('each branch needs a name and a recipe');
      validateRecipe?.(entry.recipe);
    } catch (error) {
      return ignored(`Branch ${JSON.stringify(entry?.name)} failed scene validation (${error.message}), so the variants were ignored.`);
    }
    branches.push({ name: entry.name, recipe: entry.recipe, stale: entry.stale === true });
  }
  return { branches, baseKey: typeof document.baseKey === 'string' ? document.baseKey : null, notice: null };
}
