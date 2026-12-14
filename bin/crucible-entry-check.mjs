import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function realPathForComparison(filePath) {
  const real = realpathSync(resolve(filePath));
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

// npm starts bin entries through a symlink (node_modules/.bin on Linux and macOS) or a shim, so argv[1] can be the link
// while import.meta.url is the real file. Compare real paths; on Windows compare case-insensitively (drive letter case).
// When a path cannot be resolved (a script argument that is not a file), compare the plain paths: an import of this
// module from inline code must not start the command.
export function isEntryScript(moduleUrl, scriptPath = process.argv[1]) {
  if (!scriptPath) {
    return false;
  }
  try {
    return realPathForComparison(scriptPath) === realPathForComparison(fileURLToPath(moduleUrl));
  } catch {
    return resolve(scriptPath) === fileURLToPath(moduleUrl);
  }
}
