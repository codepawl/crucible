import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRE_PUSH_AFFECTED_CAP, planPrePush, preflightEnvironment, shouldRunPreflight } from '../scripts/pre-push.mjs';
import { planHooksInstall } from '../scripts/install-git-hooks.mjs';

const someSha = 'a'.repeat(40);
const deletedSha = '0'.repeat(40);

test('pushing a branch runs the preflight', () => {
  const pushed = `refs/heads/feat/1-x ${someSha} refs/heads/feat/1-x ${deletedSha}\n`;
  assert.deepEqual(shouldRunPreflight(pushed, {}), { run: true, reason: null, pushedShas: [someSha] });
});

test('pushing HEAD to a branch runs the preflight', () => {
  const pushed = `HEAD ${someSha} refs/heads/feat/1-x ${someSha}\n`;
  assert.equal(shouldRunPreflight(pushed, {}).run, true);
});

test('deleting a branch or pushing only a tag skips the preflight', () => {
  const deletion = `(delete) ${deletedSha} refs/heads/old ${someSha}\n`;
  assert.equal(shouldRunPreflight(deletion, {}).run, false);
  const tag = `refs/tags/v1.0.0 ${someSha} refs/tags/v1.0.0 ${deletedSha}\n`;
  assert.match(shouldRunPreflight(tag, {}).reason, /tags or deletions/);
  assert.equal(shouldRunPreflight('', {}).run, false);
});

test('pushing several branches lists the commit of each for the last-pass check', () => {
  const otherSha = 'b'.repeat(40);
  const pushed = `refs/heads/a ${someSha} refs/heads/a ${deletedSha}\n(delete) ${deletedSha} refs/heads/old ${someSha}\nHEAD ${otherSha} refs/heads/b ${someSha}\n`;
  assert.deepEqual(shouldRunPreflight(pushed, {}).pushedShas, [someSha, otherSha]);
});

test('a push whose trees all match the last preflight pass runs the gates without tests', () => {
  const tree = 'c'.repeat(40);
  const plan = planPrePush({ pushedTrees: [tree, tree], lastPass: { tree } });
  assert.deepEqual(plan.args, ['--skip-tests', '--gates-only']);
  assert.match(plan.message, /already passed preflight/);
});

test('a push with a tree the last preflight pass did not cover runs the capped affected tests', () => {
  const tree = 'c'.repeat(40);
  const capped = ['--skip-tests', '--affected-cap', String(PRE_PUSH_AFFECTED_CAP)];
  assert.deepEqual(planPrePush({ pushedTrees: [tree, 'd'.repeat(40)], lastPass: { tree } }).args, capped);
  assert.deepEqual(planPrePush({ pushedTrees: [tree], lastPass: null }).args, capped);
  assert.deepEqual(planPrePush({ pushedTrees: [null], lastPass: { tree } }).args, capped, 'an unreadable tree never matches');
  assert.deepEqual(planPrePush({ pushedTrees: [], lastPass: { tree } }).args, capped);
  assert.equal(PRE_PUSH_AFFECTED_CAP, 60);
});

test('SKIP_PREFLIGHT=1 skips the preflight', () => {
  const pushed = `refs/heads/main ${someSha} refs/heads/main ${someSha}\r\n`;
  assert.deepEqual(shouldRunPreflight(pushed, { SKIP_PREFLIGHT: '1' }), { run: false, reason: 'SKIP_PREFLIGHT=1' });
});

test('the preflight runs without the hook variables that point git at this repository', () => {
  const hookEnvironment = {
    PATH: '/usr/bin',
    GIT_DIR: '/repo/.git',
    GIT_INDEX_FILE: '/repo/.git/index',
    GIT_WORK_TREE: '/repo',
    GIT_QUARANTINE_PATH: '/repo/.git/objects/incoming',
    GIT_SSH_COMMAND: 'ssh -i key',
    SKIP_PREFLIGHT: '0',
  };
  assert.deepEqual(preflightEnvironment(hookEnvironment), {
    PATH: '/usr/bin',
    GIT_SSH_COMMAND: 'ssh -i key',
    SKIP_PREFLIGHT: '0',
  });
});

test('hooks install only in a local git checkout without another hooks folder', () => {
  const local = { isCi: false, isGitCheckout: true, currentHooksPath: null };
  assert.equal(planHooksInstall(local).install, true);
  assert.equal(planHooksInstall({ ...local, isCi: true }).reason, 'CI');
  assert.equal(planHooksInstall({ ...local, isGitCheckout: false }).reason, 'not a git checkout');
  assert.equal(planHooksInstall({ ...local, currentHooksPath: '.githooks' }).reason, 'already installed');
  assert.match(planHooksInstall({ ...local, currentHooksPath: '.husky' }).reason, /already \.husky/);
});
