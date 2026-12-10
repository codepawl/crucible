import { writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export const PROBLEM_REPORT_ENVIRONMENT_VARIABLE = 'MCP_PROBLEM_REPORT';
export const MAX_PROBLEM_ENTRIES = 50;
export const MAX_PROBLEM_MESSAGE_BYTES = 200;

const ABSOLUTE_PATH_PATTERN = /(?:[A-Za-z]:[\\/]|\/)[^\s'"`),;]*/g;
const LONG_TOKEN_PATTERN = /[A-Za-z0-9+/_=-]{24,}/g;

// Keeps what failed and what to pass; drops paths and token-like strings a caller may have put in an error.
export function normalizeProblemMessage(rawText) {
  const flattened = String(rawText ?? '')
    .replace(ABSOLUTE_PATH_PATTERN, match => (match.length > 1 ? '<path>' : match))
    .replace(LONG_TOKEN_PATTERN, '<token>')
    .replace(/\s+/g, ' ')
    .trim();
  let message = flattened;
  while (Buffer.byteLength(message) > MAX_PROBLEM_MESSAGE_BYTES) {
    message = message.slice(0, -1);
  }
  return message;
}

export function assertProblemReportPath(reportPath) {
  if (typeof reportPath !== 'string' || !isAbsolute(reportPath)) {
    throw new Error(`CRUCIBLE_${PROBLEM_REPORT_ENVIRONMENT_VARIABLE} must be an absolute file path, such as /home/me/crucible-problems.json. Got ${JSON.stringify(reportPath)}.`);
  }
}

// One report per server run: failures grouped by tool and message, counted by call number (never by time), so the same
// calls always write the same bytes. At most MAX_PROBLEM_ENTRIES groups are kept; the rest only add to otherFailedCalls.
export function createProblemReporter(reportPath) {
  if (!reportPath) {
    return null;
  }
  assertProblemReportPath(reportPath);
  const groups = new Map();
  let calls = 0;
  let failedCalls = 0;
  let otherFailedCalls = 0;

  function buildReport() {
    const problems = [...groups.values()].sort((first, second) => second.count - first.count || first.firstCall - second.firstCall);
    return { version: 1, calls, failedCalls, otherFailedCalls, problems };
  }

  return function recordCall(toolName, failure) {
    calls += 1;
    if (!failure) {
      return;
    }
    failedCalls += 1;
    const message = normalizeProblemMessage(failure);
    const key = `${toolName}\n${message}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      existing.lastCall = calls;
    } else if (groups.size < MAX_PROBLEM_ENTRIES) {
      groups.set(key, { tool: toolName, message, count: 1, firstCall: calls, lastCall: calls });
    } else {
      otherFailedCalls += 1;
    }
    try {
      writeFileSync(reportPath, `${JSON.stringify(buildReport(), null, 2)}\n`);
    } catch (error) {
      console.error(`Crucible problem report write failed: ${error.message}`);
    }
  };
}
