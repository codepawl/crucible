// Runs the pull request gates of the `Test` workflow on this checkout, picked by the files the branch changed, and ends with
// one summary line per check and how to fix each failure. Made for people and coding agents alike: every check runs even
// after one fails, full logs go to artifacts/preflight/, and only the tail of a failing log is printed.
// Usage: npm run preflight                 every check that applies to the changed files
//        npm run preflight -- --skip-tests  run only the affected unit tests (scripts/test-affected.mjs) and skip the rest and the coverage gate
//        npm run preflight -- --json        print the summary as JSON after the logs
//        npm run preflight -- --base <ref>  compare with another ref than origin/main
// The pre-push hook (scripts/pre-push.mjs) adds --affected-cap <n>, which hands the affected tests a cap, or --gates-only,
// which skips them because artifacts/preflight/last-pass.json says this tree already passed (#4310).
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isScannedPath } from './check-names.mjs';
import { isLargeFileCandidate } from './check-large-file-growth.mjs';
import { isScannedPath as isOutsideNameScannedPath } from './check-outside-names.mjs';
import { RELEASE_FIX, readReleaseProblem } from './check-release-changelog.mjs';
import { isFragmentName } from './changelog-fragments.mjs';
import { lockMachineForLocalTests } from './machine-lock.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const logFolder = join(root, 'artifacts', 'preflight');
const failingLogTailLines = 30;
export const LAST_PASS_PATH = 'artifacts/preflight/last-pass.json';
// scripts/test-affected.mjs prints a line that starts with this when the cap cuts the set; preflight copies it to its output.
export const LEFT_TO_CI_PREFIX = 'Left to CI:';
export const GATES_ONLY_REASON = `this tree already passed preflight (${LAST_PASS_PATH})`;

// A --gates-only run holds no machine lock, so it can overlap a full preflight in the same checkout. It writes its logs and
// its site build into a folder of its own, so neither run truncates the other's logs or empties the other's build output.
export function gatesOnlyFolder(processId = process.pid) {
  return `artifacts/preflight/gates-only-${processId}`;
}

export function logFolderFor(args, processId = process.pid) {
  if (!args.includes('--gates-only')) return logFolder;
  return join(root, gatesOnlyFolder(processId));
}

// Files a pull request must never edit. Each one is reset by a maintainer at release time.
export const PROTECTED_FILES = Object.freeze({
  'CHANGELOG.md': 'Add a changes/<issue>.md note instead (changes/README.md). Two pull requests that edit CHANGELOG.md conflict.',
  'bench/size/budgets.json': 'Accept a size increase with a changes/<issue>.size.md line instead (bench/size/README.md).',
  'bench/size/baseline.json': 'Accept a size increase with a changes/<issue>.size.md line instead (bench/size/README.md).',
  'bench/tool-cost-budgets.json': 'Accept a tool cost increase with a changes/<issue>.size.md line instead (bench/tool-cost/README.md).',
});

const userFacingPattern = /^(src|bin|packages|skills)\//;
const shippedCodePattern = /^(src|bin|packages)\/|^package(-lock)?\.json$|^(config\/)?vite\.lib\.config\.js$|^scripts\/build-mcp\.mjs$/;
const toolCodePattern = /^(src\/agent-|src\/mcp|bin\/)|^scripts\/(build-mcp|measure-tool-cost|check-tool-cost|mcp-server|mcp-(input|union)-errors|capabilities-topics|tool-examples)/;
const linkedTextPattern = /\.(md|html)$/;
// Files whose change can break a link inside the npm package: a shipped doc, or the "files" list that decides what ships.
const packageDocPattern = /^(docs|skills)\/|^(README|ROADMAP)\.md$|^package\.json$|^assets\/looks\//;

// Checks a GPU or a person's eyes must run. CONTRIBUTING.md lists them; these patterns only point out the ones that may apply.
const MANUAL_CHECKS = Object.freeze([
  { pattern: /shader|light|material|environment|shadow|tone|fog|sky/, command: 'npm run reference', reason: 'shaders, lighting or materials' },
  { pattern: /skin|gltf|pose|retarget|skeleton|(^|[-/])ik[-.]/, command: 'npm run smoke:character', reason: 'skinning, glTF, poses or IK' },
  { pattern: /^src\/(agent-|mcp)|^bin\//, command: 'npm run smoke:mcp', reason: 'MCP tools or the preview' },
  { pattern: /^src\/(renderer|frame|render)/, command: 'npm run benchmark:runtime', reason: 'the frame path' },
  { pattern: /^(?:src\/(?:renderer|glaze-|webgpu-|render-|post-|frame-)|.*shader)/, command: 'npm run parity:backends', reason: 'render code, which WebGPU and WebGL2 must draw alike' },
]);

// The same rule the fold uses, so a note this gate accepts is a note changes:fold writes into CHANGELOG.md.
// A note in a subfolder of changes/ or named readme.md passes a looser check and is then skipped by the fold.
function isNewChangeNote(path) {
  const [folder, name, ...deeper] = path.split('/');
  return folder === 'changes' && name !== undefined && deeper.length === 0 && isFragmentName(name);
}

const RELEASE_SKIP_REASON = 'a release: the version changed, so the notes are folded and the budgets reset (CONTRIBUTING.md#release)';

// True when the package version differs between two package.json texts. A release branch is the only change that bumps it.
export function isVersionBump(basePackageText, headPackageText) {
  if (!basePackageText || !headPackageText) return false;
  return JSON.parse(basePackageText).version !== JSON.parse(headPackageText).version;
}

// Decides which checks apply to a list of changed paths. Pure, so tests can call it without git.
// `baseRef` is the ref size and tool cost compare with; `releaseProblem` is what check-release-changelog.mjs found on a release.
// `addedPaths` are the changed paths this branch adds. Only an added note is this pull request's note: a deleted note, or an
// edit of a note another pull request added, is a change to something else. Without it every changed path counts as added.
// `affectedCap` caps the affected tests (scripts/test-affected.mjs --cap); `gatesOnly` skips them. Both only apply with `skipTests`.
export function planChecks(changedPaths, { skipTests = false, release = false, baseRef = null, releaseProblem = null, addedPaths = null, affectedCap = null, gatesOnly = false } = {}) {
  const baseArguments = baseRef ? ['--', '--base', baseRef] : [];
  const paths = changedPaths.map(path => path.replace(/\\/g, '/'));
  const addedNotePaths = (addedPaths ?? changedPaths).map(path => path.replace(/\\/g, '/'));
  const changesShippedCode = paths.some(path => shippedCodePattern.test(path));
  const changesToolCode = paths.some(path => toolCodePattern.test(path));
  const checks = [];

  const protectedEdits = paths.filter(path => path in PROTECTED_FILES);
  checks.push({
    name: 'protected files',
    kind: 'inline',
    skipped: release ? RELEASE_SKIP_REASON : null,
    failure: !release && protectedEdits.length ? protectedEdits.map(path => `${path}: ${PROTECTED_FILES[path]}`).join('\n') : null,
    fix: 'Revert the edits named above: git checkout origin/main -- <file>',
  });

  checks.push({
    name: 'release changelog',
    kind: 'inline',
    skipped: release ? null : 'the version did not change',
    failure: release ? releaseProblem : null,
    fix: RELEASE_FIX,
  });

  const needsNote = !release && paths.some(path => userFacingPattern.test(path));
  const hasNote = addedNotePaths.some(path => isNewChangeNote(path) && !path.endsWith('.size.md'));
  let noteSkipReason = needsNote ? null : 'no change under src/, bin/, packages/ or skills/';
  if (release) noteSkipReason = RELEASE_SKIP_REASON;
  checks.push({
    name: 'change note',
    kind: 'inline',
    skipped: noteSkipReason,
    failure: needsNote && !hasNote ? 'The branch changes shipped code but adds no changes/<issue>.md.' : null,
    fix: 'Add changes/<issue>.md with one bullet, such as "- `bar` takes a `foo` option (#123)" (changes/README.md).',
  });

  checks.push(linkedTextCheck(paths));
  checks.push(packageLinksCheck(paths));
  checks.push({
    name: 'names',
    command: ['node', 'scripts/check-names.mjs'],
    skipped: paths.some(path => isScannedPath(path)) ? null : 'no scanned source file changed',
    fix: 'Rename each declaration the report names to what it holds; only i j k n, x y z u v, t, w h, r g b a and _ may stay short (scripts/check-names.mjs).',
  });
  checks.push({
    name: 'outside names',
    command: ['node', 'scripts/check-outside-names.mjs', '--base', baseRef ?? 'origin/main'],
    skipped: paths.some(path => isOutsideNameScannedPath(path)) ? null : 'no public text file changed',
    fix: 'Describe the behaviour instead of naming the outside tool on each line the report names; a keymap preset or file format name is allowed in that context (scripts/check-outside-names.mjs).',
  });
  checks.push({
    name: 'large file growth',
    command: ['node', 'scripts/check-large-file-growth.mjs', '--base', baseRef ?? 'origin/main'],
    skipped: paths.some(path => isLargeFileCandidate(path)) ? null : 'no src/*.js file changed',
    fix: 'Add the feature as its own registered module instead of growing the big file (#3381).',
  });
  checks.push({
    name: 'tool schemas',
    command: ['npm', 'run', 'check:tool-schemas'],
    skipped: changesToolCode ? null : 'no MCP tool code changed',
    fix: 'Fix the schema the report names; every client profile must accept it (scripts/check-tool-schemas.mjs).',
  });
  checks.push({
    name: 'size',
    command: ['npm', 'run', 'size', ...baseArguments],
    skipped: changesShippedCode ? null : 'no shipped code changed',
    fix: 'Shrink the change, or add "- entry:<name>: <why it is worth the bytes>" to changes/<issue>.size.md (bench/size/README.md).',
  });
  checks.push({
    name: 'tool cost',
    command: ['npm', 'run', 'tool-cost', ...baseArguments],
    skipped: changesToolCode ? null : 'no MCP tool code changed',
    fix: 'Move rare detail into scene_capabilities or a shared schema, or add "- tool:<name>: <why>" to changes/<issue>.size.md (bench/tool-cost/README.md).',
  });

  // Vite refuses a second build of the same project while one runs. The gates-only build writes its own output folder,
  // so it can skip that lock instead of failing the push while a full preflight builds the site.
  const siteBuildCommand = gatesOnly
    ? ['npx', 'vite', 'build', '--outDir', `${gatesOnlyFolder()}/site-check`, '--emptyOutDir', '--bypass-lock']
    : ['npm', 'run', 'check:site-build'];
  checks.push({
    name: 'site build',
    command: siteBuildCommand,
    skipped: changesSitePages(paths) ? null : 'no shipped code or page changed',
    fix: 'Fix the module or import error in the log; npm run deploy runs the same build.',
  });

  const testSkip = skipTests ? 'skipped with --skip-tests' : null;
  let affectedSkip = skipTests ? null : 'the full unit test pass below covers them';
  if (skipTests && gatesOnly) affectedSkip = GATES_ONLY_REASON;
  const capArguments = skipTests && affectedCap !== null ? ['--cap', String(affectedCap)] : [];
  checks.push({
    name: 'affected tests',
    command: ['node', 'scripts/test-affected.mjs', ...(baseRef ? ['--base', baseRef] : []), ...capArguments],
    skipped: affectedSkip,
    echoPrefix: LEFT_TO_CI_PREFIX,
    fix: 'Run the failing file alone with node --test tests/<file>.test.js. Never weaken a test to make it pass.',
  });
  checks.push({
    name: 'build library',
    command: ['npm', 'run', 'build:lib'],
    skipped: testSkip,
    after: ['package links'],
    fix: 'Fix the build error in the log; the MCP tests need build/.',
  });
  // The test files are named via glob, as CI lists them: left to find tests itself, node --test also runs
  // scripts/test-*.mjs as tests, and passing all 1,100+ paths exceeds the Windows cmd.exe command line limit.
  checks.push({
    name: 'unit tests and coverage',
    command: ['npm', 'run', 'test:coverage', '--', '--test-reporter=dot', '--test-reporter-destination=stdout', '--test-reporter=lcov', '--test-reporter-destination=coverage/lcov.info', 'tests/*.test.js'],
    skipped: testSkip,
    dependsOn: 'build library',
    fix: 'Run the failing file alone with node --test tests/<file>.test.js. Never weaken a test to make it pass.',
  });
  checks.push({
    name: 'coverage gate',
    command: ['npm', 'run', 'coverage:gate', '--', 'coverage'],
    skipped: testSkip,
    dependsOn: 'unit tests and coverage',
    fix: 'Add tests for the new code. config/coverage-baseline.json may only go up.',
  });
  return checks;
}

function changesSitePages(paths) {
  return paths.some(path => shippedCodePattern.test(path) || /\.html$|^public\/|^vite\.config\.js$|^scripts\/vite-site-pages\.mjs$/.test(path));
}

function linkedTextCheck(paths) {
  const changesLinkedText = paths.some(path => linkedTextPattern.test(path));
  return {
    name: 'links',
    command: ['npm', 'run', 'check:links'],
    skipped: changesLinkedText ? null : 'no Markdown or HTML changed',
    fix: 'Fix or remove each link the report names.',
  };
}

function packageLinksCheck(paths) {
  const changesPackageDocs = paths.some(path => packageDocPattern.test(path));
  return {
    name: 'package links',
    command: ['node', 'scripts/check-package-links.mjs'],
    skipped: changesPackageDocs ? null : 'no doc or package file list changed',
    fix: 'A doc that ships in the npm package links to a guide that does not. Use https://crucible.codepawl.com/<guide>.md for that guide, or add it to "files" in package.json. npm run check:links:package is the full check on the packed archive.',
  };
}

export function manualChecksFor(changedPaths) {
  const paths = changedPaths.map(path => path.replace(/\\/g, '/'));
  return MANUAL_CHECKS.filter(check => paths.some(path => check.pattern.test(path)));
}

function git(args, folder = root) {
  const result = spawnSync('git', args, { cwd: folder, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

// --no-renames lists both sides of a rename, so a moved protected file still counts as a change to it.
export function changedPathsSince(baseRef, folder = root) {
  const mergeBase = git(['merge-base', baseRef, 'HEAD'], folder) ?? baseRef;
  const committedAndStaged = git(['diff', '--name-only', '--no-renames', mergeBase], folder) ?? '';
  const untracked = git(['ls-files', '--others', '--exclude-standard'], folder) ?? '';
  const lines = `${committedAndStaged}\n${untracked}`.split('\n').filter(Boolean);
  return [...new Set(lines)].sort();
}

// The paths the branch adds (committed, staged or untracked), for the change note check.
export function addedPathsSince(baseRef, folder = root) {
  const mergeBase = git(['merge-base', baseRef, 'HEAD'], folder) ?? baseRef;
  const committedAndStaged = git(['diff', '--name-only', '--no-renames', '--diff-filter=A', mergeBase], folder) ?? '';
  const untracked = git(['ls-files', '--others', '--exclude-standard'], folder) ?? '';
  const lines = `${committedAndStaged}\n${untracked}`.split('\n').filter(Boolean);
  return [...new Set(lines)].sort();
}

function logPathFor(check, folder) {
  return join(folder, `${check.name.replace(/\W+/g, '-')}.log`);
}

export const DEFAULT_CONCURRENCY = 4;

function defaultRunCommand(check, folder = logFolder) {
  return new Promise(resolvePromise => {
    const logPath = logPathFor(check, folder);
    const log = createWriteStream(logPath);
    const [program, ...args] = check.command;
    const child = spawn(program, args, { cwd: root, shell: process.platform === 'win32', env: process.env });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on('close', code => {
      log.end(() => resolvePromise({ code, logPath }));
    });
  });
}

export async function runChecks(checks, {
  concurrency = DEFAULT_CONCURRENCY,
  logFolderPath = logFolder,
  runCommand = check => defaultRunCommand(check, logFolderPath),
  writeOutput = text => process.stdout.write(text),
  readLog = path => readFileSync(path, 'utf8'),
  tailLines = failingLogTailLines,
  rootFolder = root,
} = {}) {
  const limit = Math.max(1, concurrency);
  const results = new Array(checks.length);
  const resultsByName = new Map();
  const knownNames = new Set(checks.map(check => check.name));
  const pending = checks.map((check, index) => ({ check, index }));
  const inFlight = new Set();

  function finish(index, check, result) {
    results[index] = result;
    resultsByName.set(check.name, result);
  }

  function isReady(check) {
    if (check.dependsOn && knownNames.has(check.dependsOn) && !resultsByName.has(check.dependsOn)) return false;
    if (check.after?.some(name => knownNames.has(name) && !resultsByName.has(name))) return false;
    return true;
  }

  function resolveImmediate() {
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (let i = 0; i < pending.length; i++) {
        const { check, index } = pending[i];
        if (check.skipped) {
          finish(index, check, { name: check.name, status: 'skip', detail: check.skipped });
          pending.splice(i, 1);
          progressed = true;
          break;
        }
        if (!isReady(check)) continue;
        const dependency = check.dependsOn ? resultsByName.get(check.dependsOn) : null;
        if (dependency && dependency.status !== 'ok') {
          finish(index, check, { name: check.name, status: 'skip', detail: `${check.dependsOn} did not pass` });
          pending.splice(i, 1);
          progressed = true;
          break;
        }
        if (check.kind === 'inline') {
          finish(index, check, check.failure
            ? { name: check.name, status: 'fail', detail: check.failure, fix: check.fix }
            : { name: check.name, status: 'ok' });
          pending.splice(i, 1);
          progressed = true;
          break;
        }
      }
    }
  }

  async function executeCommand(check, index) {
    writeOutput(`… ${check.name}: ${check.command.join(' ')}\n`);
    const startedAt = Date.now();
    const { code, logPath } = await runCommand(check);
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    const normalizedRoot = rootFolder.replace(/\\/g, '/');
    const normalizedLog = logPath.replace(/\\/g, '/');
    const log = normalizedLog.startsWith(normalizedRoot) ? normalizedLog.slice(normalizedRoot.length) : normalizedLog;
    if (check.echoPrefix) {
      const echoed = readLog(logPath).split(/\r?\n/).filter(line => line.startsWith(check.echoPrefix));
      for (const line of echoed) writeOutput(`${line}\n`);
    }
    if (code === 0) {
      finish(index, check, { name: check.name, status: 'ok', detail: `${seconds} s`, log });
    } else {
      const tail = readLog(logPath).trimEnd().split(/\r?\n/).slice(-tailLines).join('\n');
      writeOutput(`\n--- last ${tailLines} lines of ${log} ---\n${tail}\n---\n\n`);
      finish(index, check, { name: check.name, status: 'fail', detail: `exit ${code} after ${seconds} s`, log, fix: check.fix });
    }
  }

  while (pending.length > 0 || inFlight.size > 0) {
    resolveImmediate();
    while (inFlight.size < limit) {
      const readyIndex = pending.findIndex(({ check }) => isReady(check));
      if (readyIndex === -1) break;
      const { check, index } = pending.splice(readyIndex, 1)[0];
      const task = executeCommand(check, index).finally(() => inFlight.delete(task));
      inFlight.add(task);
    }
    if (inFlight.size > 0) {
      await Promise.race(inFlight);
    } else if (pending.length > 0) {
      throw new Error(`Unresolvable preflight check dependencies: ${pending.map(entry => entry.check.name).join(', ')}`);
    }
  }

  return results;
}

function printSummary(results, manualChecks) {
  const marks = { ok: 'ok  ', fail: 'FAIL', skip: 'skip' };
  console.log('\nPreflight summary');
  for (const result of results) {
    const detail = result.detail ? ` (${result.detail.split('\n')[0]})` : '';
    console.log(`${marks[result.status]} ${result.name}${detail}`);
    if (result.status === 'fail') {
      for (const line of result.detail.split('\n').slice(1)) console.log(`     ${line}`);
      if (result.log) console.log(`     log: ${result.log}`);
      console.log(`     fix: ${result.fix}`);
    }
  }
  if (manualChecks.length) {
    console.log('\nNot run here, may apply (they need a GPU or a person, see CONTRIBUTING.md):');
    for (const check of manualChecks) console.log(`     ${check.command}  for ${check.reason}`);
  }
}

function valueAfter(args, flag) {
  const index = args.indexOf(flag);
  return index < 0 ? null : args[index + 1];
}

// Builds the checks for one run: what changed since `baseRef`, whether it is a release, and the plan with `baseRef` handed to size and tool cost.
export async function planFromArguments(args, baseRef, folder = root) {
  const changedPaths = changedPathsSince(baseRef, folder);
  const release = isVersionBump(git(['show', `${baseRef}:package.json`], folder), readFileSync(join(folder, 'package.json'), 'utf8'));
  const releaseProblem = release ? await readReleaseProblem(folder) : null;
  const capText = valueAfter(args, '--affected-cap');
  const affectedCap = capText === null ? null : parseAffectedCap(capText);
  const checks = planChecks(changedPaths, {
    skipTests: args.includes('--skip-tests') || args.includes('--gates-only'),
    gatesOnly: args.includes('--gates-only'),
    affectedCap,
    release,
    baseRef,
    releaseProblem,
    addedPaths: addedPathsSince(baseRef, folder),
  });
  return { changedPaths, checks };
}

// A --gates-only run starts no test pass, so it takes no machine lock: a push of a tree that already passed must not queue
// behind another session's full preflight for minutes. Every other run holds the lock.
export function needsMachineLock(args) {
  return !args.includes('--gates-only');
}

function parseAffectedCap(text) {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new Error('--affected-cap needs a whole number of test files, for example --affected-cap 60.');
  return value;
}

// Decides whether a run earns a last-pass record. Only a run whose tests ran in full (no --gates-only), on a clean tree
// compared with origin/main, counts: a dirty tree is not the tree git pushes, and another base can make the affected set empty.
// Pure, so tests can call it without git.
export function shouldRecordPass({ failed, args, baseRef, treeBefore, treeAfter, cleanBefore, cleanAfter }) {
  if (failed) return false;
  if (args.includes('--gates-only')) return false;
  if (baseRef !== 'origin/main') return false;
  if (!cleanBefore || !cleanAfter) return false;
  return Boolean(treeBefore) && treeBefore === treeAfter;
}

export function lastPassRecord({ tree, args, now = new Date() }) {
  const mode = args.includes('--skip-tests') ? 'skip-tests' : 'full';
  return { tree, base: 'origin/main', mode, capped: args.includes('--affected-cap'), recordedAt: now.toISOString() };
}

// The recorded pass, or null when there is none or it does not parse.
export function readLastPass(folder = root) {
  const path = join(folder, LAST_PASS_PATH);
  if (!existsSync(path)) return null;
  try {
    const record = JSON.parse(readFileSync(path, 'utf8'));
    return typeof record?.tree === 'string' ? record : null;
  } catch {
    return null;
  }
}

function treeState(folder = root) {
  const status = git(['status', '--porcelain', '--untracked-files=normal'], folder);
  return { tree: git(['rev-parse', 'HEAD^{tree}'], folder), clean: status === '' };
}

async function main(args) {
  const baseRef = valueAfter(args, '--base') ?? 'origin/main';
  if (baseRef === 'origin/main' && git(['fetch', '--quiet', 'origin', 'main']) === null) {
    console.warn('Could not fetch origin/main; comparing with the local copy, which may be stale.');
  }
  if (git(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]) === null) {
    console.error(`The base ref ${baseRef} does not exist. Fetch it, or pass --base <ref>.`);
    process.exit(2);
  }
  const runLogFolder = logFolderFor(args);
  mkdirSync(runLogFolder, { recursive: true });
  mkdirSync(join(root, 'coverage'), { recursive: true });

  const { changedPaths, checks } = await planFromArguments(args, baseRef);
  console.log(`${changedPaths.length} files changed since ${baseRef}.`);
  const before = treeState();
  if (needsMachineLock(args)) await lockMachineForLocalTests('npm run preflight');
  const results = await runChecks(checks, { logFolderPath: runLogFolder });
  const after = treeState();
  const manualChecks = manualChecksFor(changedPaths);
  printSummary(results, manualChecks);
  if (args.includes('--json')) {
    console.log(JSON.stringify({ base: baseRef, results, manualChecks: manualChecks.map(check => check.command) }, null, 2));
  }
  const failed = results.some(result => result.status === 'fail');
  const record = shouldRecordPass({ failed, args, baseRef, treeBefore: before.tree, treeAfter: after.tree, cleanBefore: before.clean, cleanAfter: after.clean });
  if (record) {
    writeFileSync(join(root, LAST_PASS_PATH), `${JSON.stringify(lastPassRecord({ tree: after.tree, args }), null, 2)}\n`);
  }
  if (!failed && runLogFolder !== logFolder) rmSync(runLogFolder, { recursive: true, force: true });
  console.log(failed ? '\nPreflight failed. The Test workflow would fail the same way.' : '\nPreflight passed.');
  process.exit(failed ? 1 : 0);
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  await main(process.argv.slice(2));
}
