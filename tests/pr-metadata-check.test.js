import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPullRequest,
  isAutoCloseExempt,
  isDirectLookPath,
  isLightPullRequest,
  isLookFile,
  isLookPath,
  sectionOf,
} from '../scripts/pr-metadata-check.mjs';
import {
  CLOSE_AFTER_HOURS,
  HOUR_MS,
  REMINDER_AFTER_HOURS,
  buildMarker,
  decideActions,
  parseMarker,
  renderStatusComment,
} from '../scripts/pr-metadata-flow.mjs';
import { checkOnePullRequest, readHoldHistory } from '../scripts/pr-metadata-run.mjs';
import { failingGatesFor } from '../scripts/check-change-note.mjs';

const goodBody = `## What changed

Adds a thing.

Closes #12

## Evidence

Frame time 9.1 ms before, 7.4 ms after.

## How I checked it

\`npm run preflight\` passed, 14 checks ok.
`;

const withoutEvidence = goodBody.replace('## Evidence\n\nFrame time 9.1 ms before, 7.4 ms after.\n\n', '');

function pullRequest(overrides = {}) {
  return {
    body: goodBody,
    title: 'Add a thing (#12)',
    author: 'someone',
    authorAssociation: 'NONE',
    labels: ['goal:ai', 'enhancement'],
    milestone: '5 Agent surface',
    draft: false,
    ...overrides,
  };
}

function file(filename) {
  return { filename, additions: 1, deletions: 0 };
}

const shippedFiles = [file('src/scene.js'), file('changes/12.md')];

function fixIds(input) {
  return checkPullRequest(input).contributorFixes.map(item => item.id);
}

test('a complete pull request has no fixes and no todos', () => {
  const result = checkPullRequest({ pr: pullRequest(), files: shippedFiles });
  assert.deepEqual(result, { contributorFixes: [], maintainerTodos: [], addLabels: [], removeLabels: [] });
});

test('a missing Closes or Part of line is a contributor fix', () => {
  const body = goodBody.replace('Closes #12', 'Closes #');
  assert.deepEqual(fixIds({ pr: pullRequest({ body }), files: shippedFiles }), ['missing-issue-link']);
  const partOf = goodBody.replace('Closes #12', 'Part of #12');
  assert.deepEqual(fixIds({ pr: pullRequest({ body: partOf }), files: shippedFiles }), []);
});

test('nested comment markers are stripped until none are left', () => {
  const body = goodBody.replace('Closes #12', '<!<!-- x -->-- Closes #12 -->');
  assert.deepEqual(fixIds({ pr: pullRequest({ body }), files: shippedFiles }), ['missing-issue-link']);
  assert.equal(sectionOf('<!<!-- x -->-- ## Ran -->\n## Ran\nnpm test', 'Ran'), 'npm test');
});

test('an issue link inside an HTML comment does not count', () => {
  const body = goodBody.replace('Closes #12', '<!-- Closes #12 -->');
  assert.deepEqual(fixIds({ pr: pullRequest({ body }), files: shippedFiles }), ['missing-issue-link']);
});

test('an empty or template-only "How I checked it" is a contributor fix', () => {
  const emptyBody = goodBody.replace(/## How I checked it[\s\S]*$/, '## How I checked it\n\n<!-- Paste the commands. -->\n- [ ] preflight\n');
  assert.deepEqual(fixIds({ pr: pullRequest({ body: emptyBody }), files: shippedFiles }), ['empty-how-checked']);
  const missingSection = goodBody.replace(/## How I checked it[\s\S]*$/, '');
  assert.deepEqual(fixIds({ pr: pullRequest({ body: missingSection }), files: shippedFiles }), ['empty-how-checked']);
});

test('shipped code without changes/<issue>.md is a contributor fix, and a size note does not count', () => {
  assert.deepEqual(fixIds({ pr: pullRequest(), files: [file('src/scene.js')] }), ['missing-change-note']);
  assert.deepEqual(fixIds({ pr: pullRequest(), files: [file('skills/a/SKILL.md'), file('changes/12.size.md')] }), ['missing-change-note', 'missing-bench-table']);
  assert.deepEqual(fixIds({ pr: pullRequest(), files: [file('packages/x/index.js'), file('changes/12-edges.md')] }), []);
});

test('a pull request needs no evidence section or picture, for shipped code or a look change', () => {
  assert.deepEqual(fixIds({ pr: pullRequest({ body: withoutEvidence }), files: shippedFiles }), []);
  assert.deepEqual(fixIds({ pr: pullRequest({ body: withoutEvidence }), files: [file('src/shaders.js'), file('changes/12.md')] }), []);
});

test('a local path in the body is a contributor fix, for every kind of path', () => {
  const windowsPath = ['C:', 'Users', 'me', 'work'].join('\\');
  for (const path of [windowsPath, '/home/me/work', '/Users/me/work']) {
    const body = `${goodBody}\nSee ${path}/out.png\n`;
    assert.deepEqual(fixIds({ pr: pullRequest({ body }), files: shippedFiles }), ['local-path'], path);
  }
  const placeholder = `${goodBody}\nUse /home/<name>/ as an example.\n`;
  assert.deepEqual(fixIds({ pr: pullRequest({ body: placeholder }), files: shippedFiles }), []);
});

test('a tool schema or skill change needs a bench table, or a note that there is no Claude Code login', () => {
  const files = [file('scripts/mcp-server.mjs'), file('changes/12.md')];
  assert.deepEqual(fixIds({ pr: pullRequest(), files }), ['missing-bench-table']);
  const table = `${goodBody}\n| task | before | after |\n| --- | --- | --- |\n| haiku bench | 20/28 | 22/28 |\n`;
  assert.deepEqual(fixIds({ pr: pullRequest({ body: table }), files }), []);
  const optOut = `${goodBody}\nI have no Claude Code login, so a maintainer can run the bench.\n`;
  const result = checkPullRequest({ pr: pullRequest({ body: optOut }), files });
  assert.deepEqual(result.contributorFixes, []);
  assert.ok(result.maintainerTodos.some(todo => todo.includes('agent bench')));
  assert.deepEqual(fixIds({ pr: pullRequest(), files: [file('skills/x/SKILL.md'), file('changes/12.md')] }), ['missing-bench-table']);
});

test('natural ways to say there is no bench run are accepted', () => {
  const files = [file('scripts/mcp-server.mjs'), file('changes/12.md')];
  const sentences = [
    'I have no Claude Code login; a maintainer runs the bench.',
    'I do not have a Claude Code login, please run the bench.',
    "I don't have a Claude Code login.",
    'I cannot run the bench, a maintainer can run it.',
    "I can't run the bench.",
    'No access to Claude Code.',
    'A maintainer can run the bench for me.',
    'The tool schemas are unchanged.',
  ];
  for (const sentence of sentences) {
    const body = [goodBody, sentence, ''].join("\n");
    assert.deepEqual(fixIds({ pr: pullRequest({ body }), files }), [], sentence);
  }
});

test('detail text in src/agent-scene-capabilities.js alone needs no bench table', () => {
  const files = [file('src/agent-scene-capabilities.js'), file('changes/12.md')];
  assert.deepEqual(fixIds({ pr: pullRequest(), files }), []);
});

test('a section named Ran, or a fenced block, counts as how I checked it', () => {
  const evidence = ['## Evidence', '', 'Nothing to see or measure: an internal rename.', ''];
  const ran = ['## What changed', '', 'Adds a thing.', '', 'Closes #12', '', ...evidence, '## Ran', '', 'npm run preflight passed, 14 checks ok.', ''].join('\n');
  assert.deepEqual(fixIds({ pr: pullRequest({ body: ran }), files: shippedFiles }), []);
  const checked = ran.replace('## Ran', '## Checked');
  assert.deepEqual(fixIds({ pr: pullRequest({ body: checked }), files: shippedFiles }), []);
  const fence = '`'.repeat(3);
  const fenced = ['## What changed', '', 'Closes #12', '', ...evidence, fence, 'node --test tests/a.test.js', '# pass 4', fence, ''].join('\n');
  assert.deepEqual(fixIds({ pr: pullRequest({ body: fenced }), files: shippedFiles }), []);
});

test('look paths are detected by whole name parts', () => {
  for (const path of ['src/shaders.js', 'src/lighting.js', 'src/material-pbr.js', 'src/environment.js', 'src/post/bloom.js', 'packages/a/fog.js', 'src/shadow-map.glsl.js']) {
    assert.ok(isLookPath(path), path);
  }
  for (const path of ['src/flight-path.js', 'src/highlight.js', 'docs/lighting.md', 'tests/lighting.test.js', 'src/mesh.js']) {
    assert.ok(!isLookPath(path), path);
  }
});

const messageOnlyPatch = [
  '@@ -65,6 +65,9 @@ export function registerShaderFeatureCode(feature, slots) {',
  ' export function requireFeatureCode(feature) {',
  "+  if (typeof feature !== 'string' || feature.length === 0) {",
  '+    throw new Error(`A material snippet needs its registered feature name. Fix: pass the snippet through normalizeMaterialSnippet.`);',
  '+  }',
  '   const slots = registeredFeatureCode.get(feature);',
].join('\n');

const validationOnlyPatch = [
  '@@ -97,7 +97,15 @@ export function createCrownSkyField(positions) {',
  ' export function vertexCoverage(positions, indices) {',
  '-  const coverage = new Float32Array(positions.length / 3);',
  '+  if (indices.length % 3 !== 0) throw new RangeError(`Pass whole triangles, got ${indices.length}.`);',
  '+  const vertexCount = positions.length / 3;',
  '+  for (let corner = 0; corner < indices.length; corner++) {',
  '+    const index = indices[corner];',
  '+    if (!Number.isInteger(index) || index < 0 || index >= vertexCount) {',
  '+      throw new RangeError(`Pass indices below ${vertexCount}.`);',
  '+    }',
  '+  }',
  '+  const coverage = new Float32Array(vertexCount);',
].join('\n');

const shaderMathPatch = [
  '@@ -10,4 +10,4 @@',
  ' const SHADER = `',
  '-  float glow = intensity * 0.5;',
  '+  float glow = intensity * 0.8;',
  '`;',
].join('\n');

const guardWithMathPatch = [
  '@@ -10,4 +10,5 @@',
  '+  if (!Number.isFinite(gain)) throw new RangeError("Pass a finite gain.");',
  '-  const glow = intensity * 0.5;',
  '+  glow = intensity * 0.8;',
].join('\n');

test('a look file whose patch only adds a thrown message or an input check is not a look change', () => {
  assert.ok(!isLookFile({ filename: 'src/shader-registry.js', patch: messageOnlyPatch }));
  assert.ok(!isLookFile({ filename: 'src/tree-sky.js', patch: validationOnlyPatch }));
});

test('a look file with a shader math change, a missing patch or math beside a guard is still a look change', () => {
  assert.ok(isLookFile({ filename: 'src/shaders.js', patch: shaderMathPatch }));
  assert.ok(isLookFile({ filename: 'src/shaders.js', patch: guardWithMathPatch }));
  assert.ok(isLookFile({ filename: 'src/shader-registry.js' }));
  assert.ok(!isLookFile({ filename: 'src/scene.js', patch: shaderMathPatch }));
});

test('a number tuned or added on a const line beside a throw is still a look change', () => {
  const throwLine = '+  if (!Number.isFinite(gain)) throw new RangeError("Pass a finite gain.");';
  const tuned = ['@@ -1,3 +1,4 @@', throwLine, '-const EXPOSURE = 1.2;', '+const EXPOSURE = 1.5;'].join('\n');
  const fresh = ['@@ -1,3 +1,4 @@', throwLine, '+const brightness = 0.8;'].join('\n');
  const unchangedNumber = ['@@ -1,3 +1,4 @@', throwLine, '-const EXPOSURE = 1.2;', '+const exposure = 1.2;'].join('\n');
  assert.ok(isLookFile({ filename: 'src/shaders.js', patch: tuned }));
  assert.ok(isLookFile({ filename: 'src/shaders.js', patch: fresh }));
  assert.ok(!isLookFile({ filename: 'src/shaders.js', patch: unchangedNumber }));
});

test('a message-only or validation-only change to a look file gets no hold label', () => {
  const files = [{ ...file('src/shader-registry.js'), patch: messageOnlyPatch }, { ...file('src/tree-sky.js'), patch: validationOnlyPatch }, file('changes/12.md')];
  const result = checkPullRequest({ pr: pullRequest(), files });
  assert.ok(!result.addLabels.includes('hold:look-approval'));
  assert.ok(!result.maintainerTodos.some(todo => /^Look change/.test(todo)));
  const mathFiles = [{ ...file('src/shaders.js'), patch: shaderMathPatch }, file('changes/12.md')];
  const mathResult = checkPullRequest({ pr: pullRequest(), files: mathFiles });
  assert.ok(mathResult.addLabels.includes('hold:look-approval'));
});

test('a look change adds hold:look-approval once and asks for no picture', () => {
  const files = [file('src/lighting.js'), file('changes/12.md')];
  const result = checkPullRequest({ pr: pullRequest({ body: withoutEvidence }), files });
  assert.deepEqual(result.contributorFixes, []);
  assert.ok(result.addLabels.includes('hold:look-approval'));
  const held = checkPullRequest({ pr: pullRequest({ labels: ['goal:ai', 'enhancement', 'hold:look-approval'] }), files });
  assert.ok(!held.addLabels.includes('hold:look-approval'));
});

test('docs-only, CI-only and test-only pull requests skip every rule except the local path', () => {
  const bare = pullRequest({ body: '' });
  for (const files of [[file('docs/guide.md')], [file('.github/workflows/test.yml')], [file('tests/a.test.js')], [file('README.md'), file('docs/a.md')]]) {
    assert.ok(isLightPullRequest(files));
    assert.deepEqual(fixIds({ pr: bare, files }), []);
  }
  assert.deepEqual(fixIds({ pr: pullRequest({ body: 'see /home/me/x' }), files: [file('docs/guide.md')] }), ['local-path']);
  assert.ok(!isLightPullRequest([file('docs/a.md'), file('skills/a/SKILL.md')]));
  assert.ok(!isLightPullRequest([]));
});

test('missing labels and milestone are maintainer todos and add needs-triage, never contributor fixes', () => {
  const result = checkPullRequest({ pr: pullRequest({ labels: [], milestone: null }), files: shippedFiles });
  assert.deepEqual(result.contributorFixes, []);
  assert.equal(result.maintainerTodos.length, 3);
  assert.deepEqual(result.addLabels, ['needs-triage']);
  const fixed = checkPullRequest({ pr: pullRequest({ labels: ['goal:ai', 'bug', 'needs-triage'] }), files: shippedFiles });
  assert.deepEqual(fixed.removeLabels, ['needs-triage']);
});

test('status:needs-author follows the contributor fixes, except for exempt authors', () => {
  const failing = checkPullRequest({ pr: pullRequest({ body: '' }), files: shippedFiles });
  assert.ok(failing.addLabels.includes('status:needs-author'));
  const passing = checkPullRequest({ pr: pullRequest({ labels: ['goal:ai', 'bug', 'status:needs-author'] }), files: shippedFiles });
  assert.deepEqual(passing.removeLabels, ['status:needs-author']);
  const owner = checkPullRequest({ pr: pullRequest({ body: '', author: 'anxuanng' }), files: shippedFiles });
  assert.ok(owner.contributorFixes.length > 0);
  assert.ok(!owner.addLabels.includes('status:needs-author'));
});

test('a bot author such as Dependabot gets no contributor fixes and no author label', () => {
  const dependabotPullRequest = pullRequest({
    author: 'dependabot[bot]',
    authorAssociation: 'NONE',
    title: 'Bump actions/checkout from 6 to 7',
    body: 'Bumps actions/checkout.',
    labels: [],
    milestone: null,
  });
  const files = [file('src/scene.js')];
  const result = checkPullRequest({ pr: dependabotPullRequest, files });
  assert.deepEqual(result.contributorFixes, []);
  assert.ok(!result.addLabels.includes('status:needs-author'));
  assert.ok(fixIds({ pr: pullRequest({ author: 'someone', body: 'Bumps.', labels: [] }), files }).length > 0);
});

test('owner, members, collaborators and bots are exempt from auto close', () => {
  assert.ok(isAutoCloseExempt({ author: 'anxuanng', authorAssociation: 'NONE' }));
  assert.ok(isAutoCloseExempt({ author: 'AnXuanNg', authorAssociation: 'NONE' }));
  assert.ok(isAutoCloseExempt({ author: 'dependabot[bot]', authorAssociation: 'NONE' }));
  for (const authorAssociation of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    assert.ok(isAutoCloseExempt({ author: 'x', authorAssociation }));
  }
  assert.ok(!isAutoCloseExempt({ author: 'x', authorAssociation: 'FIRST_TIME_CONTRIBUTOR' }));
});

test('sectionOf reads a section up to the next heading', () => {
  assert.equal(sectionOf('## A\none\n## B\ntwo', 'a').trim(), 'one');
  assert.equal(sectionOf('## A\none', 'missing'), null);
});

const someFix = [{ id: 'x', message: 'Fix x.', docsAnchor: 'link-the-issue' }];

test('the clock starts at the first failure, reminds once 24 hours before the close and closes at 72 hours', () => {
  const start = Date.parse('2026-11-01T00:00:00.000Z');
  const base = { contributorFixes: someFix, exempt: false, draft: false, labels: [] };
  const first = decideActions({ ...base, now: start, previousState: null });
  assert.equal(first.statusState.firstFailedAt, '2026-11-01T00:00:00.000Z');
  assert.ok(!first.remind && !first.close);
  const state = first.statusState;
  const early = decideActions({ ...base, now: start + (REMINDER_AFTER_HOURS - 1) * HOUR_MS, previousState: state });
  assert.ok(!early.remind);
  const reminder = decideActions({ ...base, now: start + REMINDER_AFTER_HOURS * HOUR_MS, previousState: state });
  assert.ok(reminder.remind && !reminder.close);
  assert.equal(reminder.closeDate, '2026-11-04');
  const again = decideActions({ ...base, now: start + (REMINDER_AFTER_HOURS + 2) * HOUR_MS, previousState: reminder.statusState });
  assert.ok(!again.remind);
  const closing = decideActions({ ...base, now: start + CLOSE_AFTER_HOURS * HOUR_MS, previousState: reminder.statusState });
  assert.ok(closing.close);
});

test('exempt authors, drafts and needs-owner-decision are never reminded or closed', () => {
  const previousState = { firstFailedAt: '2026-11-01T00:00:00.000Z' };
  const now = Date.parse('2026-11-10T00:00:00.000Z');
  const base = { contributorFixes: someFix, exempt: false, draft: false, labels: [], previousState, now };
  assert.ok(decideActions(base).close);
  for (const change of [{ exempt: true }, { draft: true }, { labels: ['needs-owner-decision'] }]) {
    const decision = decideActions({ ...base, ...change });
    assert.ok(!decision.close && !decision.remind, JSON.stringify(change));
  }
});

test('a pull request that passes again clears the clock, and a reopened one starts a new clock', () => {
  const previousState = { firstFailedAt: '2026-11-01T00:00:00.000Z', reminderSentAt: '2026-11-03T00:00:00.000Z' };
  const now = Date.parse('2026-11-10T00:00:00.000Z');
  const passing = decideActions({ now, contributorFixes: [], previousState, exempt: false, draft: false, labels: [] });
  assert.deepEqual(passing.statusState, {});
  const reopened = decideActions({ now, contributorFixes: someFix, previousState, exempt: false, draft: false, labels: [], reopened: true });
  assert.equal(reopened.statusState.firstFailedAt, '2026-11-10T00:00:00.000Z');
  assert.ok(!reopened.close);
  assert.equal(decideActions({ now, contributorFixes: [], previousState: null, exempt: false, draft: false, labels: [] }).statusState, null);
});

test('the marker round trips and the comment stays warm and short', () => {
  const marker = buildMarker('pr-metadata-status', { firstFailedAt: '2026-11-01T00:00:00.000Z' });
  assert.deepEqual(parseMarker(marker, 'pr-metadata-status'), { firstFailedAt: '2026-11-01T00:00:00.000Z' });
  assert.equal(parseMarker('no marker', 'pr-metadata-status'), null);
  const comment = renderStatusComment({ contributorFixes: someFix, firstFailedAt: '2026-11-01T00:00:00.000Z', exempt: false });
  assert.match(comment, /^<!-- pr-metadata-status firstFailedAt=2026-11-01T00:00:00.000Z -->/);
  assert.match(comment, /Thank you/);
  assert.match(comment, /CONTRIBUTING\.md#link-the-issue/);
  assert.match(comment, /2026-11-04/);
  assert.match(comment, /first answer within about 7 days/);
});

function fakeGitHub({ pullRequest: pr, files = [], comments = [], events = [] }) {
  const calls = [];
  const record = name => async params => {
    calls.push({ name, params });
    return { data: pr };
  };
  return {
    calls,
    paginate: async method => (method === 'files' ? files : method === 'comments' ? comments : events),
    rest: {
      pulls: { get: record('get'), listFiles: 'files', update: record('closePullRequest') },
      issues: {
        listComments: 'comments',
        listEvents: 'events',
        addLabels: record('addLabels'),
        removeLabel: record('removeLabel'),
        createComment: record('createComment'),
        updateComment: record('updateComment'),
      },
    },
  };
}

function apiPullRequest(overrides = {}) {
  return {
    state: 'open',
    body: '',
    title: 'Add a thing',
    user: { login: 'someone' },
    author_association: 'NONE',
    labels: [],
    milestone: null,
    draft: false,
    ...overrides,
  };
}

test('the runner posts one friendly comment for a new pull request and labels it', async () => {
  const github = fakeGitHub({ pullRequest: apiPullRequest(), files: [{ filename: 'src/scene.js' }] });
  const messages = [];
  const outcome = await checkOnePullRequest({ github, repo: { owner: 'o', repo: 'r' }, number: 5, now: Date.parse('2026-11-01T00:00:00Z'), reopened: false, dryRun: false, log: line => messages.push(line) });
  const names = github.calls.map(call => call.name);
  assert.deepEqual(names.filter(name => name === 'createComment'), ['createComment']);
  assert.ok(names.includes('addLabels'));
  assert.ok(outcome.result.contributorFixes.length >= 3);
  assert.ok(!names.includes('closePullRequest'));
});

test('the runner closes a pull request that stayed unfixed for 72 hours, and never an owner one', async () => {
  const marker = buildMarker('pr-metadata-status', { firstFailedAt: '2026-11-01T00:00:00.000Z' });
  const comments = [{ id: 9, user: { login: 'github-actions[bot]' }, body: `${marker}\nold` }];
  const now = Date.parse('2026-11-09T00:00:00Z');
  const contributor = fakeGitHub({ pullRequest: apiPullRequest(), files: [{ filename: 'src/scene.js' }], comments });
  await checkOnePullRequest({ github: contributor, repo: {}, number: 5, now, reopened: false, dryRun: false, log() {} });
  assert.ok(contributor.calls.some(call => call.name === 'closePullRequest'));
  const owner = fakeGitHub({ pullRequest: apiPullRequest({ user: { login: 'anxuanng' } }), files: [{ filename: 'src/scene.js' }], comments });
  const outcome = await checkOnePullRequest({ github: owner, repo: {}, number: 6, now, reopened: false, dryRun: false, log() {} });
  assert.ok(!owner.calls.some(call => ['closePullRequest', 'createComment', 'updateComment'].includes(call.name)));
  assert.ok(outcome.result.contributorFixes.length > 0);
});

test('a dry run changes nothing and a hold label that was added before is not added again', async () => {
  const dry = fakeGitHub({ pullRequest: apiPullRequest(), files: [{ filename: 'src/lighting.js' }] });
  await checkOnePullRequest({ github: dry, repo: {}, number: 5, now: 0, reopened: false, dryRun: true, log() {} });
  assert.deepEqual(dry.calls.map(call => call.name), ['get']);
  const removedByOwner = fakeGitHub({
    pullRequest: apiPullRequest(),
    files: [{ filename: 'src/lighting.js' }],
    events: [
      { event: 'labeled', label: { name: 'hold:look-approval' }, actor: { login: 'github-actions[bot]' } },
      { event: 'unlabeled', label: { name: 'hold:look-approval' }, actor: { login: 'anxuanng' } },
    ],
  });
  const approved = await checkOnePullRequest({ github: removedByOwner, repo: {}, number: 5, now: 0, reopened: false, dryRun: false, log() {} });
  const added = removedByOwner.calls.filter(call => call.name === 'addLabels').flatMap(call => call.params.labels);
  assert.ok(!added.includes('hold:look-approval'));
  assert.ok(!approved.result.maintainerTodos.some(todo => todo.startsWith('Look change')));
});

test('a look change the owner approved by removing the hold label gets no hold again', () => {
  const files = [file('src/lighting.js'), file('changes/12.md')];
  const approved = checkPullRequest({ pr: pullRequest({ lookApproved: true }), files });
  assert.deepEqual(approved.contributorFixes, []);
  assert.ok(!approved.addLabels.includes('hold:look-approval'));
  assert.ok(!approved.maintainerTodos.some(todo => todo.startsWith('Look change')));
  const waiting = checkPullRequest({ pr: pullRequest({ lookApproved: false }), files });
  assert.ok(waiting.addLabels.includes('hold:look-approval'));
});

test('the CI gate fails a shipped change without a note and a protected file edit', () => {
  assert.deepEqual(failingGatesFor(['src/a.js']).map(gate => gate.name), ['change note']);
  assert.deepEqual(failingGatesFor(['src/a.js', 'changes/1.md']), []);
  assert.deepEqual(failingGatesFor(['CHANGELOG.md']).map(gate => gate.name), ['protected files']);
  assert.deepEqual(failingGatesFor(['docs/a.md']), []);
});

test('a draft left past the close time is reminded before it closes once it is marked ready', () => {
  const start = Date.parse('2026-11-01T00:00:00.000Z');
  const base = { contributorFixes: someFix, exempt: false, labels: [] };
  const state = { firstFailedAt: '2026-11-01T00:00:00.000Z' };
  const whileDraft = decideActions({ ...base, draft: true, previousState: state, now: start + 100 * HOUR_MS });
  assert.ok(!whileDraft.close && !whileDraft.remind);
  const readyAt = start + 101 * HOUR_MS;
  const ready = decideActions({ ...base, draft: false, previousState: whileDraft.statusState, now: readyAt });
  assert.ok(!ready.close, 'a ready PR must not close on the run that follows a long draft');
  const reminder = decideActions({ ...base, draft: false, previousState: ready.statusState, now: readyAt + REMINDER_AFTER_HOURS * HOUR_MS });
  assert.ok(reminder.remind && !reminder.close);
  const closing = decideActions({ ...base, draft: false, previousState: reminder.statusState, now: readyAt + CLOSE_AFTER_HOURS * HOUR_MS });
  assert.ok(closing.close);
  const earlyDraft = decideActions({ ...base, draft: true, previousState: state, now: start + 10 * HOUR_MS });
  assert.equal(earlyDraft.statusState.firstFailedAt, '2026-11-01T00:00:00.000Z');
});

test('GitHub also links a closing keyword followed by a colon', () => {
  for (const line of ['Closes: #12', 'Fixes: #12', 'Part of: #12', 'CLOSES: #12']) {
    const body = goodBody.replace('Closes #12', line);
    assert.deepEqual(fixIds({ pr: pullRequest({ body }), files: shippedFiles }), [], line);
  }
  const noNumber = goodBody.replace('Closes #12', 'Closes: nothing');
  assert.deepEqual(fixIds({ pr: pullRequest({ body: noNumber }), files: shippedFiles }), ['missing-issue-link']);
});

test('a maintainer who states the look is unchanged gets no hold; an outside author still does (#2951)', () => {
  const files = [file('src/subsurface-shader.js'), file('changes/12.md')];
  const unchangedBody = `${goodBody}\nThe look is unchanged: the shader declares one uniform once.\n`;
  const maintainer = checkPullRequest({ pr: pullRequest({ body: unchangedBody, author: 'anxuanng', authorAssociation: 'OWNER' }), files });
  assert.ok(!maintainer.addLabels.includes('hold:look-approval'));
  assert.ok(!maintainer.maintainerTodos.some(todo => todo.startsWith('Look change')));
  const member = checkPullRequest({ pr: pullRequest({ body: unchangedBody, authorAssociation: 'MEMBER' }), files });
  assert.ok(!member.addLabels.includes('hold:look-approval'));
  const outside = checkPullRequest({ pr: pullRequest({ body: unchangedBody }), files });
  assert.ok(outside.addLabels.includes('hold:look-approval'));
  const silentMaintainer = checkPullRequest({ pr: pullRequest({ author: 'anxuanng', authorAssociation: 'OWNER' }), files });
  assert.ok(silentMaintainer.addLabels.includes('hold:look-approval'));
  const hidden = `${goodBody}\n<!-- The look is unchanged. -->\n`;
  const commented = checkPullRequest({ pr: pullRequest({ body: hidden, author: 'anxuanng', authorAssociation: 'OWNER' }), files });
  assert.ok(commented.addLabels.includes('hold:look-approval'));
});

test('a render that proved the pixels unchanged keeps the hold off a maintainer look change and marks it identical (#3761)', () => {
  const files = [file('src/lighting.js'), file('changes/12.md')];
  const maintainer = pullRequest({ authorAssociation: 'MEMBER', pixelsUnchanged: true });
  const proven = checkPullRequest({ pr: maintainer, files });
  assert.ok(!proven.addLabels.includes('hold:look-approval'));
  assert.ok(proven.addLabels.includes('look:identical'));
  assert.ok(!proven.maintainerTodos.some(todo => todo.startsWith('Look change')));
  const outside = checkPullRequest({ pr: pullRequest({ pixelsUnchanged: true }), files });
  assert.ok(outside.addLabels.includes('hold:look-approval'), 'an outside pull request keeps the hold whatever its render says');
  assert.ok(!outside.addLabels.includes('look:identical'));
  const unproven = checkPullRequest({ pr: pullRequest({ authorAssociation: 'MEMBER', pixelsUnchanged: false }), files });
  assert.ok(unproven.addLabels.includes('hold:look-approval'));
  const notLook = checkPullRequest({ pr: pullRequest({ authorAssociation: 'MEMBER', pixelsUnchanged: true }), files: shippedFiles });
  assert.ok(!notLook.addLabels.includes('look:identical'), 'only a look change is marked');
});

test('the proof takes off only a hold the bot added, and a push without proof drops the mark and brings the hold back', () => {
  const files = [file('src/lighting.js'), file('changes/12.md')];
  const held = labels => pullRequest({ authorAssociation: 'MEMBER', pixelsUnchanged: true, labels: ['goal:ai', 'enhancement', ...labels] });
  assert.ok(checkPullRequest({ pr: { ...held(['hold:look-approval']), holdAddedByBot: true }, files }).removeLabels.includes('hold:look-approval'));
  assert.ok(!checkPullRequest({ pr: { ...held(['hold:look-approval']), holdAddedByBot: false }, files }).removeLabels.includes('hold:look-approval'),
    'a hold a person added stays');
  const pushedAgain = checkPullRequest({ pr: { ...held(['look:identical']), pixelsUnchanged: false }, files });
  assert.ok(pushedAgain.removeLabels.includes('look:identical'));
  assert.ok(pushedAgain.addLabels.includes('hold:look-approval'));
});

test('only the owner removing the hold approves the look, and the bot knows the hold it added', () => {
  const added = actor => ({ event: 'labeled', label: { name: 'hold:look-approval' }, actor: { login: actor } });
  const removed = actor => ({ event: 'unlabeled', label: { name: 'hold:look-approval' }, actor: { login: actor } });
  assert.deepEqual(readHoldHistory([added('github-actions[bot]'), removed('anxuanng')], []), { lookApproved: true, holdAddedByBot: false });
  assert.equal(readHoldHistory([added('github-actions[bot]'), removed('github-actions[bot]')], []).lookApproved, false,
    'the bot taking its hold off after a render approves nothing');
  assert.equal(readHoldHistory([added('github-actions[bot]'), removed('a-collaborator')], []).lookApproved, false);
  assert.deepEqual(readHoldHistory([added('github-actions[bot]')], ['hold:look-approval']), { lookApproved: false, holdAddedByBot: true });
  assert.equal(readHoldHistory([added('github-actions[bot]'), removed('anxuanng'), added('anxuanng')], ['hold:look-approval']).holdAddedByBot, false);
  assert.equal(readHoldHistory([{ event: 'labeled', label: { name: 'bug' }, actor: { login: 'anxuanng' } }], []).lookApproved, false);
});

test('the runner reads the pixels unchanged check of the head commit and takes off the hold it added', async () => {
  const pullRequestWithHold = apiPullRequest({ author_association: 'MEMBER', head: { sha: 'abc123' }, labels: [{ name: 'hold:look-approval' }] });
  const events = [{ event: 'labeled', label: { name: 'hold:look-approval' }, actor: { login: 'github-actions[bot]' } }];
  const run = async checkRuns => {
    const github = fakeGitHub({ pullRequest: pullRequestWithHold, files: [{ filename: 'src/lighting.js' }], events });
    const queries = [];
    github.rest.checks = { listForRef: async params => {
      queries.push(params);
      return { data: { check_runs: checkRuns } };
    } };
    await checkOnePullRequest({ github, repo: { owner: 'o', repo: 'r' }, number: 5, now: 0, reopened: false, dryRun: false, log() {} });
    return { github, queries };
  };
  const passed = await run([{ app: { slug: 'github-actions' }, conclusion: 'success' }]);
  assert.equal(passed.queries[0].ref, 'abc123');
  assert.equal(passed.queries[0].check_name, 'pixels unchanged');
  assert.ok(passed.github.calls.some(call => call.name === 'removeLabel' && call.params.name === 'hold:look-approval'));
  for (const checkRuns of [[], [{ app: { slug: 'other-app' }, conclusion: 'success' }], [{ app: { slug: 'github-actions' }, conclusion: 'skipped' }]]) {
    const { github } = await run(checkRuns);
    assert.ok(!github.calls.some(call => call.name === 'removeLabel' && call.params.name === 'hold:look-approval'));
  }
});

test('a maintainer pull request on a broad look path holds only when Look diff reports changed pixels, while direct look paths and outside pull requests still pre-hold (#4150)', async () => {
  assert.ok(isDirectLookPath('src/shaders.js'));
  assert.ok(isDirectLookPath('src/lighting.js'));
  assert.ok(isDirectLookPath('src/post/bloom.js'));
  assert.ok(!isDirectLookPath('src/material-pbr.js'));
  assert.ok(!isDirectLookPath('src/environment.js'));
  assert.ok(!isDirectLookPath('src/light-bake.js'));

  const broadFiles = [file('src/material-pbr.js'), file('changes/12.md')];
  const maintainerUnproven = checkPullRequest({ pr: pullRequest({ authorAssociation: 'MEMBER' }), files: broadFiles });
  assert.ok(!maintainerUnproven.addLabels.includes('hold:look-approval'));
  assert.ok(!maintainerUnproven.maintainerTodos.some(todo => todo.startsWith('Look change')));

  const maintainerChanged = checkPullRequest({ pr: pullRequest({ authorAssociation: 'MEMBER', pixelsChanged: true }), files: broadFiles });
  assert.ok(maintainerChanged.addLabels.includes('hold:look-approval'));
  assert.ok(maintainerChanged.maintainerTodos.some(todo => todo.startsWith('Look change')));

  const outsideBroad = checkPullRequest({ pr: pullRequest({ authorAssociation: 'NONE' }), files: broadFiles });
  assert.ok(outsideBroad.addLabels.includes('hold:look-approval'));

  const directFiles = [file('src/shaders.js'), file('changes/12.md')];
  const maintainerDirect = checkPullRequest({ pr: pullRequest({ authorAssociation: 'MEMBER' }), files: directFiles });
  assert.ok(maintainerDirect.addLabels.includes('hold:look-approval'));

  const pullRequestBroad = apiPullRequest({ author_association: 'MEMBER', head: { sha: 'def456' }, labels: [] });
  const github = fakeGitHub({ pullRequest: pullRequestBroad, files: [{ filename: 'src/material-pbr.js' }] });
  github.rest.checks = {
    listForRef: async ({ check_name: checkName }) => ({
      data: {
        check_runs: checkName === 'pixels changed' ? [{ app: { slug: 'github-actions' }, conclusion: 'success' }] : [],
      },
    }),
  };
  await checkOnePullRequest({ github, repo: { owner: 'o', repo: 'r' }, number: 9, now: 0, reopened: false, dryRun: false, log() {} });
  const added = github.calls.filter(call => call.name === 'addLabels').flatMap(call => call.params.labels);
  assert.ok(added.includes('hold:look-approval'));
});
