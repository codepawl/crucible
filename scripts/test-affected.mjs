// Runs every tests/*.test.js that mentions one of the given source files, by name, or reaches one of them through the import graph.
// Usage: npm run test:affected -- src/foo.js scripts/bar.mjs
//        npm run test:affected            with no files, uses the files changed since origin/main (as preflight does)
//        npm run test:affected -- --cap 60  past 60 files, run only the affected ones recorded as fast plus the guard tests
//                                            and leave the rest to CI (the pre-push hook passes this, #4310)
import { basename } from 'node:path';
import { readRepositorySource } from './browser-tests.mjs';
import { GUARD_TEST_PATTERN, readFastTests, readFullPassTimings, selectFastTests } from './fast-tests.mjs';
import { buildImportGraph } from './import-graph.mjs';
import { lockMachineForLocalTests } from './machine-lock.mjs';
import { LEFT_TO_CI_PREFIX, changedPathsSince } from './preflight.mjs';
import { isMainModule, listTestFiles, repositoryRoot, runTestFiles } from './test-run.mjs';

function toPosix(path) {
  return path.replace(/\\/g, '/');
}

function escapeForPattern(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// One pattern for all names: a name starts after a path separator, a quote or whitespace.
function mentionPattern(filePaths) {
  const names = new Set(filePaths.map(filePath => escapeForPattern(basename(filePath))));
  return new RegExp(`(^|[/'"\`\\s])(?:${[...names].join('|')})`);
}

// Test files (repo-relative, sorted) that reach a changed file through imports or re-exports of any depth, or that name a
// changed file or a file that reaches it (a script they spawn or read by path).
export function findAffectedTests(sourcePaths, folder = repositoryRoot) {
  const graph = buildImportGraph(folder);
  const reached = graph.reachedFrom(sourcePaths.map(toPosix));
  const pattern = mentionPattern([...reached]);
  return listTestFiles(folder).filter(testFile => reached.has(testFile) || pattern.test(graph.sourceOf(testFile)));
}

// Keeps the affected set when it fits under `cap`. Past it, keeps the affected files in `fastFiles` plus every guard test
// in `allTestFiles`, affected or not (a guard test fails CI for any new src file, #2938). Pure, so tests need no timings on disk.
export function capAffectedTests(affectedFiles, { cap, fastFiles, allTestFiles }) {
  if (cap === null || affectedFiles.length <= cap) {
    return { files: affectedFiles, capped: false, leftCount: 0 };
  }
  const fast = new Set(fastFiles);
  const keptFast = affectedFiles.filter(file => fast.has(file));
  const guards = allTestFiles.filter(file => GUARD_TEST_PATTERN.test(file));
  const files = [...new Set([...keptFast, ...guards])].sort();
  const kept = new Set(files);
  const leftCount = affectedFiles.filter(file => !kept.has(file)).length;
  return { files, capped: true, leftCount };
}

export function leftToCiLine({ affectedCount, cap, leftCount }) {
  return `${LEFT_TO_CI_PREFIX} ${leftCount} of ${affectedCount} affected test files, over the pre-push cap of ${cap}. CI runs them. Run them here with npm run test:affected.`;
}

export function parseAffectedArguments(arguments_) {
  let baseRef = 'origin/main';
  const files = [];
  for (let index = 0; index < arguments_.length; index++) {
    const argument = arguments_[index];
    if (argument === '--base') {
      const value = arguments_[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--base needs a git ref such as origin/main.');
      baseRef = value;
      index += 1;
      continue;
    }
    if (argument.startsWith('--base=')) {
      const value = argument.slice('--base='.length);
      if (!value) throw new Error('--base needs a git ref such as origin/main.');
      baseRef = value;
      continue;
    }
    if (argument === '--cap') {
      index += 1;
      continue;
    }
    if (!argument.startsWith('--')) files.push(argument);
  }
  return { baseRef, files };
}

// The --cap value, or null when it is absent.
export function parseCapArgument(arguments_) {
  const index = arguments_.indexOf('--cap');
  if (index < 0) return null;
  const value = Number(arguments_[index + 1]);
  if (!Number.isInteger(value) || value < 1) throw new Error('--cap needs a whole number of test files, for example --cap 60.');
  return value;
}

function fastTestFiles(allTestFiles) {
  const timings = readFastTests();
  if (timings === null) return [];
  const selection = selectFastTests(timings, allTestFiles, { fullPassTimings: readFullPassTimings(), readSource: readRepositorySource() });
  return selection.files;
}

async function main(arguments_) {
  const { baseRef, files } = parseAffectedArguments(arguments_);
  const cap = parseCapArgument(arguments_);
  const sourcePaths = files.length > 0 ? files : changedPathsSince(baseRef);
  if (sourcePaths.length === 0) {
    console.log(`No files changed since ${baseRef}; skipping affected tests.`);
    return;
  }
  const affected = findAffectedTests(sourcePaths);
  if (affected.length === 0) {
    console.log(`No test file mentions ${sourcePaths.length} changed file(s). Name the files to check: npm run test:affected -- <files...>`);
    return;
  }
  const allTestFiles = listTestFiles();
  const overCap = cap !== null && affected.length > cap;
  const fastFiles = overCap ? fastTestFiles(allTestFiles) : [];
  const { files: toRun, capped, leftCount } = capAffectedTests(affected, { cap, fastFiles, allTestFiles });
  if (capped) {
    console.log(`Running ${toRun.length} of ${affected.length} affected test file(s): the ones recorded as fast, plus the guard tests.`);
    console.log(leftToCiLine({ affectedCount: affected.length, cap, leftCount }));
  } else {
    console.log(`Running ${affected.length} test file(s) that mention ${sourcePaths.length} file(s).`);
  }
  if (toRun.length === 0) return;
  await lockMachineForLocalTests('npm run test:affected');
  process.exit(runTestFiles(toRun).code);
}

if (isMainModule(import.meta.url)) await main(process.argv.slice(2));
