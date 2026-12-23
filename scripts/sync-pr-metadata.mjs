#!/usr/bin/env node
// Fills the assignee, milestone and labels of new pull requests and issues (#1944).
// When a maintainer labels or milestones an issue later, the issue's priority, goal and milestone are copied to its open pull requests (#3753).
// planMetadataChanges is pure: event in, planned additions out. The I/O layer below it talks to the GitHub API with fetch.
// It only ever adds things: no DELETE call, no comment. Run by .github/workflows/sync-pr-metadata.yml, which never checks out PR code.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MAINTAINER_LOGIN = 'anxuanng';
const PRIORITY_PREFIX = 'priority:';
const GOAL_PREFIX = 'goal:';
const LINK_PATTERN = /\b(?:part of|closes?|closed|fix(?:es|ed)?|resolves?|resolved)\s+#(\d+)/i;
const PULL_REQUEST_EVENT = 'pull_request_target';
const ISSUE_EVENT = 'issues';
const ISSUE_ACTIONS_THAT_PROPAGATE = new Set(['labeled', 'milestoned']);
const MAX_LINKED_PULL_REQUESTS = 20;

export function findLinkedIssueNumberInBody(body) {
  if (typeof body !== 'string') {
    return undefined;
  }
  const match = LINK_PATTERN.exec(body);
  return match ? Number(match[1]) : undefined;
}

function requireObject(value, description) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${description} must be an object; pass the parsed GitHub event payload.`);
  }
  return value;
}

function requireItemNumber(item, description) {
  if (!Number.isInteger(item.number) || item.number < 1) {
    throw new Error(`${description}.number must be a positive integer; got ${JSON.stringify(item.number)}.`);
  }
}

function requireArrayField(item, field, description) {
  if (!Array.isArray(item[field])) {
    throw new Error(`${description}.${field} must be an array; got ${JSON.stringify(item[field])}.`);
  }
}

function hasLabelWithPrefix(labelNames, prefix) {
  return labelNames.some((name) => name.startsWith(prefix));
}

function labelsToAddFromIssue(linkedIssueLabelNames, pullRequestLabelNames) {
  const labelsToAdd = [];
  for (const prefix of [PRIORITY_PREFIX, GOAL_PREFIX]) {
    if (hasLabelWithPrefix(pullRequestLabelNames, prefix)) {
      continue;
    }
    labelsToAdd.push(...linkedIssueLabelNames.filter((name) => name.startsWith(prefix)));
  }
  return labelsToAdd;
}

/** Pure: the priority, goal labels and milestone a pull request lacks. Both arguments are `{ labels: string[], milestone }`. */
function planInheritedMetadata(pullRequest, linkedIssue) {
  const plan = { addLabels: labelsToAddFromIssue(linkedIssue.labels, pullRequest.labels) };
  if (!pullRequest.milestone && linkedIssue.milestone) {
    plan.milestone = { number: linkedIssue.milestone.number, title: linkedIssue.milestone.title };
  }
  return plan;
}

function labelNameOf(label) {
  return typeof label === 'string' ? label : label.name;
}

function planPullRequest(payload, linkedIssue) {
  const pullRequest = requireObject(payload.pull_request, 'payload.pull_request');
  requireItemNumber(pullRequest, 'payload.pull_request');
  requireArrayField(pullRequest, 'labels', 'payload.pull_request');
  requireArrayField(pullRequest, 'assignees', 'payload.pull_request');
  const plan = { addLabels: [], addAssignees: [] };
  if (pullRequest.assignees.length === 0) {
    plan.addAssignees.push(MAINTAINER_LOGIN);
  }
  if (!linkedIssue) {
    return plan;
  }
  const inherited = planInheritedMetadata(
    { labels: pullRequest.labels.map(labelNameOf), milestone: pullRequest.milestone },
    { labels: (linkedIssue.labels ?? []).map(labelNameOf), milestone: linkedIssue.milestone },
  );
  plan.addLabels = inherited.addLabels;
  if (inherited.milestone) {
    plan.milestone = inherited.milestone;
  }
  return plan;
}

function planIssue(payload) {
  const issue = requireObject(payload.issue, 'payload.issue');
  requireItemNumber(issue, 'payload.issue');
  requireArrayField(issue, 'assignees', 'payload.issue');
  const plan = { addLabels: [], addAssignees: [] };
  if (issue.pull_request || ISSUE_ACTIONS_THAT_PROPAGATE.has(payload.action)) {
    return plan;
  }
  if (issue.assignees.length > 0 || isOpenForNewcomers(issue)) {
    return plan;
  }
  if (MAINTAINER_ASSOCIATIONS.has(issue.author_association)) {
    plan.addAssignees.push(MAINTAINER_LOGIN);
  } else if (!labelNamesOf(issue).includes(TRIAGE_LABEL)) {
    plan.addLabels.push(TRIAGE_LABEL);
  }
  return plan;
}

// A starter issue stays unassigned so that newcomers can see nobody holds it.
const NEWCOMER_LABELS = new Set(['good first issue', 'help wanted']);
// A maintainer's own issue is planned work, so it is assigned at once. An issue from anyone else waits under
// `needs-triage` until someone reproduces it, and only then gets an assignee (#3705): an assignee means someone owns it.
const MAINTAINER_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const TRIAGE_LABEL = 'needs-triage';

function labelNamesOf(issue) {
  const labels = Array.isArray(issue.labels) ? issue.labels : [];
  return labels.map((label) => (typeof label === 'string' ? label : label?.name));
}

function isOpenForNewcomers(issue) {
  return labelNamesOf(issue).some((name) => NEWCOMER_LABELS.has(name));
}

/** eventName is GITHUB_EVENT_NAME, payload the event JSON, linkedIssue `{ number, milestone, labels }` or undefined. */
export function planMetadataChanges({ eventName, payload, linkedIssue }) {
  requireObject(payload, 'payload');
  if (eventName === PULL_REQUEST_EVENT) {
    return planPullRequest(payload, linkedIssue);
  }
  if (eventName === ISSUE_EVENT) {
    return planIssue(payload);
  }
  throw new Error(`Unsupported event "${eventName}"; use ${PULL_REQUEST_EVENT} or ${ISSUE_EVENT}.`);
}

export function describePlan(itemNumber, plan) {
  const lines = [];
  if (plan.milestone) {
    lines.push(`#${itemNumber}: set milestone "${plan.milestone.title}"`);
  }
  for (const label of plan.addLabels) {
    lines.push(`#${itemNumber}: add label ${label}`);
  }
  for (const login of plan.addAssignees) {
    lines.push(`#${itemNumber}: assign ${login}`);
  }
  return lines;
}

function createGitHubClient({ token, fetchImplementation, apiUrl }) {
  async function send(method, path, body) {
    const response = await fetchImplementation(`${apiUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'crucible-sync-pr-metadata',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const detail = await response.text();
      const error = new Error(`GitHub ${method} ${path} failed with ${response.status}: ${detail}`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }
  return {
    get: (path) => send('GET', path),
    patch: (path, body) => send('PATCH', path, body),
    post: (path, body) => send('POST', path, body),
  };
}

const CLOSING_ISSUES_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      closingIssuesReferences(first: 1) {
        nodes { number milestone { number title } labels(first: 50) { nodes { name } } }
      }
    }
  }
}`;

async function findClosingIssue(client, repository, pullRequestNumber) {
  const [owner, name] = repository.split('/');
  const result = await client.post('/graphql', { query: CLOSING_ISSUES_QUERY, variables: { owner, name, number: pullRequestNumber } });
  if (result.errors?.length) {
    throw new Error(`GitHub GraphQL failed: ${JSON.stringify(result.errors)}`);
  }
  const node = result.data?.repository?.pullRequest?.closingIssuesReferences?.nodes?.[0];
  if (!node) {
    return undefined;
  }
  return { number: node.number, milestone: node.milestone, labels: node.labels.nodes.map((label) => label.name) };
}

async function findIssueNamedInBody(client, repository, body) {
  const issueNumber = findLinkedIssueNumberInBody(body);
  if (issueNumber === undefined) {
    return undefined;
  }
  try {
    const issue = await client.get(`/repos/${repository}/issues/${issueNumber}`);
    return { number: issue.number, milestone: issue.milestone, labels: issue.labels.map((label) => label.name) };
  } catch (error) {
    if (error.status === 404) {
      return undefined;
    }
    throw error;
  }
}

async function findLinkedIssue(client, repository, payload) {
  const pullRequest = payload.pull_request;
  return (await findClosingIssue(client, repository, pullRequest.number)) ?? (await findIssueNamedInBody(client, repository, pullRequest.body));
}

const LINKED_PULL_REQUESTS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $limit: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      closedByPullRequestsReferences(first: $limit, includeClosedPrs: false) {
        nodes { number state milestone { number title } labels(first: 50) { nodes { name } } }
      }
    }
  }
}`;

async function findPullRequestsWithClosingReference(client, repository, issueNumber) {
  const [owner, name] = repository.split('/');
  const variables = { owner, name, number: issueNumber, limit: MAX_LINKED_PULL_REQUESTS };
  const result = await client.post('/graphql', { query: LINKED_PULL_REQUESTS_QUERY, variables });
  if (result.errors?.length) {
    throw new Error(`GitHub GraphQL failed: ${JSON.stringify(result.errors)}`);
  }
  const nodes = result.data?.repository?.issue?.closedByPullRequestsReferences?.nodes ?? [];
  return nodes
    .filter((node) => node.state === 'OPEN')
    .map((node) => ({ number: node.number, milestone: node.milestone, labels: node.labels.nodes.map((label) => label.name) }));
}

async function findPullRequestsNamingIssueInBody(client, repository, issueNumber) {
  const query = encodeURIComponent(`repo:${repository} is:pr is:open ${issueNumber} in:body`);
  const result = await client.get(`/search/issues?q=${query}&per_page=${MAX_LINKED_PULL_REQUESTS}`);
  return (result.items ?? [])
    .filter((item) => item.state === 'open' && findLinkedIssueNumberInBody(item.body) === issueNumber)
    .map((item) => ({ number: item.number, milestone: item.milestone, labels: item.labels.map(labelNameOf) }));
}

async function findOpenLinkedPullRequests(client, repository, issueNumber) {
  const byNumber = new Map();
  const found = [
    ...(await findPullRequestsWithClosingReference(client, repository, issueNumber)),
    ...(await findPullRequestsNamingIssueInBody(client, repository, issueNumber)),
  ];
  for (const pullRequest of found) {
    byNumber.set(pullRequest.number, byNumber.get(pullRequest.number) ?? pullRequest);
  }
  return [...byNumber.values()].slice(0, MAX_LINKED_PULL_REQUESTS);
}

async function propagateIssueMetadata(client, repository, issue, log) {
  const linkedIssue = { labels: (issue.labels ?? []).map(labelNameOf), milestone: issue.milestone };
  const pullRequests = await findOpenLinkedPullRequests(client, repository, issue.number);
  for (const pullRequest of pullRequests) {
    const plan = { ...planInheritedMetadata(pullRequest, linkedIssue), addAssignees: [] };
    const lines = describePlan(pullRequest.number, plan);
    await applyPlan(client, repository, pullRequest.number, plan);
    lines.forEach((line) => log(line));
  }
}

async function applyPlan(client, repository, itemNumber, plan) {
  const itemPath = `/repos/${repository}/issues/${itemNumber}`;
  if (plan.milestone) {
    await client.patch(itemPath, { milestone: plan.milestone.number });
  }
  if (plan.addLabels.length > 0) {
    await client.post(`${itemPath}/labels`, { labels: plan.addLabels });
  }
  if (plan.addAssignees.length > 0) {
    await client.post(`${itemPath}/assignees`, { assignees: plan.addAssignees });
  }
}

export async function syncMetadata({ eventName, payload, repository, token, fetchImplementation = fetch, apiUrl = 'https://api.github.com', log = console.log }) {
  if (!token) {
    throw new Error('GITHUB_TOKEN is not set; pass the workflow token in the environment.');
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) {
    throw new Error(`GITHUB_REPOSITORY must look like owner/name; got ${JSON.stringify(repository)}.`);
  }
  requireObject(payload, 'payload');
  if (eventName === ISSUE_EVENT && payload.issue?.pull_request) {
    return { addLabels: [], addAssignees: [] };
  }
  const client = createGitHubClient({ token, fetchImplementation, apiUrl });
  const isPullRequest = eventName === PULL_REQUEST_EVENT && payload.pull_request;
  const linkedIssue = isPullRequest ? await findLinkedIssue(client, repository, payload) : undefined;
  const plan = planMetadataChanges({ eventName, payload, linkedIssue });
  if (eventName === ISSUE_EVENT && ISSUE_ACTIONS_THAT_PROPAGATE.has(payload.action)) {
    await propagateIssueMetadata(client, repository, payload.issue, log);
    return plan;
  }
  const itemNumber = (payload.pull_request ?? payload.issue).number;
  const lines = describePlan(itemNumber, plan);
  await applyPlan(client, repository, itemNumber, plan);
  lines.forEach((line) => log(line));
  return plan;
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    throw new Error('GITHUB_EVENT_PATH is not set; point it at the event JSON file.');
  }
  await syncMetadata({
    eventName: process.env.GITHUB_EVENT_NAME,
    payload: JSON.parse(readFileSync(eventPath, 'utf8')),
    repository: process.env.GITHUB_REPOSITORY,
    token: process.env.GITHUB_TOKEN,
    apiUrl: process.env.GITHUB_API_URL || 'https://api.github.com',
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
