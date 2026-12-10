import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function realPathForComparison(filePath) {
  const real = realpathSync(resolve(filePath));
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

// npm starts bin entries through a symlink (node_modules/.bin on Linux and macOS) or a shim, so argv[1] can be the link
// while import.meta.url is the real file. Compare real paths; on Windows compare case-insensitively (drive letter case).
// When either path cannot be resolved, say the file is the entry (when a script path was given) so the command still runs.
export function isEntryScript(moduleUrl, scriptPath = process.argv[1]) {
  if (!scriptPath) {
    return false;
  }
  try {
    return realPathForComparison(scriptPath) === realPathForComparison(fileURLToPath(moduleUrl));
  } catch {
    return true;
  }
}
