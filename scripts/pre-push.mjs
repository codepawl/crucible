// Git pre-push hook body. Runs `npm run preflight -- --skip-tests` so a branch that would fail the fast gates of the
// `Test` workflow (protected files, change note, links, tool schemas, size, tool cost) or its affected unit tests
// (`scripts/test-affected.mjs`) stops on this machine instead of on CI. The full suite stays on CI and in `npm run preflight`.
// Two things keep it short (#4310): past PRE_PUSH_AFFECTED_CAP affected files it runs only the fast ones plus the guard
// tests, and when every pushed commit has the tree a preflight already passed on, it runs the gates without tests.
// Git passes one line per pushed ref on stdin: "<local ref> <local sha> <remote ref> <remote sha>".
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { LAST_PASS_PATH, readLastPass } from './preflight.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const deletedSha = /^0+$/;
// A branch that reaches more test files than this, such as one that edits src/shaders.js, runs the fast ones only.
export const PRE_PUSH_AFFECTED_CAP = 60;

// Decides whether a push needs the preflight. Pure, so tests can call it without git.
// `pushedShas` lists the local commit of each pushed branch, for the last-pass check.
export function shouldRunPreflight(pushedRefsText, environment = {}) {
  if (environment.SKIP_PREFLIGHT === '1') {
    return { run: false, reason: 'SKIP_PREFLIGHT=1' };
  }
  const pushedBranches = pushedRefsText
    .split(/\r?\n/)
    .map(line => line.trim().split(/\s+/))
    .filter(fields => fields.length === 4)
    // The remote ref decides: `git push origin HEAD` reports the local ref as "HEAD", not refs/heads/<name>.
    .filter(([, localSha, remoteRef]) => remoteRef.startsWith('refs/heads/') && !deletedSha.test(localSha));
  if (pushedBranches.length === 0) {
    return { run: false, reason: 'no branch commits pushed (tags or deletions only)' };
  }
  return { run: true, reason: null, pushedShas: pushedBranches.map(([, localSha]) => localSha) };
}

// Picks the preflight arguments for a push. `pushedTrees` holds the tree of each pushed commit (null when git could not
// read it); `lastPass` is artifacts/preflight/last-pass.json or null. Pure, so tests can call it without git.
export function planPrePush({ pushedTrees, lastPass }) {
  const allPassed = pushedTrees.length > 0 && lastPass !== null && pushedTrees.every(tree => tree !== null && tree === lastPass.tree);
  if (allPassed) {
    return {
      args: ['--skip-tests', '--gates-only'],
      message: `pre-push: tree ${lastPass.tree.slice(0, 12)} already passed preflight (${LAST_PASS_PATH}), so the tests are skipped and the gates still run.`,
    };
  }
  return {
    args: ['--skip-tests', '--affected-cap', String(PRE_PUSH_AFFECTED_CAP)],
    message: `pre-push: running npm run preflight -- --skip-tests with the affected tests capped at ${PRE_PUSH_AFFECTED_CAP} files.`,
  };
}

function treeOf(sha, environment) {
  const result = spawnSync('git', ['rev-parse', `${sha}^{tree}`], { cwd: root, encoding: 'utf8', env: environment });
  return result.status === 0 ? result.stdout.trim() : null;
}

// Git runs the hook with variables that point at this repository (GIT_DIR, GIT_INDEX_FILE and others). A test that runs
// git in a temporary folder would inherit them and act on this repository instead: one ran `git init --bare` and set
// core.bare=true on the real repository, which broke every worktree (#1837). The preflight finds the repository from
// its working folder, so it needs none of them.
const repositoryLocationVariables = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_PREFIX',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_QUARANTINE_PATH',
  'GIT_NAMESPACE',
]);

// Returns a copy of the environment without git's repository location variables. Pure, so tests can call it.
export function preflightEnvironment(environment) {
  const kept = Object.entries(environment).filter(([name]) => !repositoryLocationVariables.has(name.toUpperCase()));
  return Object.fromEntries(kept);
}

function main() {
  const pushedRefsText = readFileSync(0, 'utf8');
  const decision = shouldRunPreflight(pushedRefsText, process.env);
  if (!decision.run) {
    console.log(`pre-push: preflight skipped, ${decision.reason}.`);
    return 0;
  }
  const environment = preflightEnvironment(process.env);
  const pushedTrees = decision.pushedShas.map(sha => treeOf(sha, environment));
  const plan = planPrePush({ pushedTrees, lastPass: readLastPass(root) });
  console.log(`${plan.message} Skip once with SKIP_PREFLIGHT=1 git push.`);
  const result = spawnSync('node', ['scripts/preflight.mjs', ...plan.args], { cwd: root, stdio: 'inherit', env: environment });
  if (result.status !== 0) {
    console.error('pre-push: push stopped. Fix the checks above, or push anyway with SKIP_PREFLIGHT=1 git push.');
  }
  return result.status ?? 1;
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  process.exit(main());
}
