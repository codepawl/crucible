// The branches an agent holds live in the scene server's memory. This file mirrors them next to the scene file as
// `<scene file name>.branches.json`, so a host that shows the scene (Studio) can list the variants. Node only.

import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { lstat, open, rename, rm, writeFile } from 'node:fs/promises';
import { BRANCH_LIMITS } from './agent-branches.js';

export const BRANCHES_FILE_FORMAT = 'crucible.branches';
export const BRANCHES_FILE_LIMITS = Object.freeze({ maximumBytes: 8 * 1024 * 1024, maximumNameLength: BRANCH_LIMITS.maximumNameLength });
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
  // A dot-prefixed random name created exclusively: a symlink planted at a guessable name is never followed.
  const temporaryPath = join(dirname(filePath), `.${basename(filePath)}.${process.pid}-${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, JSON.stringify(document), { flag: 'wx' });
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}

/** Mirror the session's current branches. `names` come from the session; recipes are read through `readBranch`. */
export async function syncBranchesFile(filePath, names, readBranch) {
  if (!filePath) return;
  const branches = [];
  let baseKey = null;
  for (const name of names) {
    const branch = await readBranch(name);
    baseKey ??= branch.baseKey ?? null;
    branches.push({ name, recipe: branch.recipe, baseKey: branch.baseKey ?? null, ...(branch.stale ? { stale: true } : {}) });
  }
  await writeBranchesFile(filePath, { baseKey, branches });
}

function ignored(notice) {
  return { branches: [], baseKey: null, notice };
}

// Reads at most the byte cap plus one byte (to see an overrun), whatever `stat` said.
async function readBounded(filePath) {
  const handle = await open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(BRANCHES_FILE_LIMITS.maximumBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length > BRANCHES_FILE_LIMITS.maximumBytes ? null : buffer.toString('utf8', 0, length);
  } finally {
    await handle.close();
  }
}

/** Read and check a branches file. Never throws: a missing file is no branches, a bad one comes back with a notice that never quotes the file. */
export async function readBranchesFile(filePath, { validateRecipe = null } = {}) {
  let information;
  try {
    information = await lstat(filePath);
  } catch {
    return { branches: [], baseKey: null, notice: null };
  }
  if (!information.isFile()) return ignored('The branches path is not a regular file, so the variants were ignored.');
  let document;
  try {
    const text = await readBounded(filePath);
    if (text === null) return ignored(`The branches file is over the ${BRANCHES_FILE_LIMITS.maximumBytes} byte limit, so the variants were ignored.`);
    document = JSON.parse(text);
  } catch {
    return ignored('The branches file could not be read as JSON, so the variants were ignored.');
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
      if (typeof entry?.name !== 'string' || !entry.name || entry.name.length > BRANCHES_FILE_LIMITS.maximumNameLength) throw new TypeError('name');
      if (!entry.recipe || typeof entry.recipe !== 'object') throw new TypeError('recipe');
      validateRecipe?.(entry.recipe);
    } catch {
      return ignored(`A branch in the file has a name over ${BRANCHES_FILE_LIMITS.maximumNameLength} characters, no recipe or a scene that fails validation, so the variants were ignored.`);
    }
    branches.push({ name: entry.name, recipe: entry.recipe, baseKey: typeof entry.baseKey === 'string' ? entry.baseKey : null, stale: entry.stale === true });
  }
  return { branches, baseKey: typeof document.baseKey === 'string' ? document.baseKey : null, notice: null };
}
