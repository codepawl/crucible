import { randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

export const PROBLEM_REPORT_ENVIRONMENT_VARIABLE = 'MCP_PROBLEM_REPORT';
export const MAX_PROBLEM_ENTRIES = 50;
export const MAX_PROBLEM_MESSAGE_BYTES = 200;
export const FAILURES_PER_WRITE = 10;
export const WRITE_DELAY_MS = 1000;

const URL_PATTERN = /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s'"`<>)]*/g;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f-\u009f]/g;
const QUOTED_PATTERN = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
const KEPT_OR_UNBALANCED_PATTERN = /(\u0001[^\u0002]*\u0002)|["'`][\s\S]*$/g;
const PLAIN_IDENTIFIER_PATTERN = /^[A-Za-z0-9_.-]{1,40}$/;
const EMAIL_PATTERN = /[^\s@<>"'`]+@[^\s@<>"'`]+/g;
const AUTHORIZATION_PATTERN = /\b(?:Bearer|Basic)\s+\S+/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_.-]*/g;
const KEY_PREFIX_PATTERN = /\b(?:sk-|sk_|pk_|rk_|ghp_|gho_|github_pat_|xox|AKIA)\S*/g;
const LONG_RUN_PATTERN = /[A-Za-z0-9+]{16,}/g;
const PATH_PATTERN = /(?<![\w<])(?:\\\\|[A-Za-z]:[\\/]|~\/|\.{1,2}\/|\/)(?:.*?(?=[,;:)\]}"'](?:\s|$))|.*)/g;
const NUMBER_PATTERN = /\d+(?:\.\d+)?/g;

function keepShortIdentifiers(match, doubleQuoted, singleQuoted, backtickQuoted) {
  const inner = doubleQuoted ?? singleQuoted ?? backtickQuoted;
  const quote = match[0];
  return PLAIN_IDENTIFIER_PATTERN.test(inner) ? `\u0001${quote}${inner}${quote}\u0002` : '<value>';
}

function cutToByteLimit(text, limit) {
  let cut = '';
  let bytes = 0;
  for (const character of text) {
    const characterBytes = Buffer.byteLength(character);
    if (bytes + characterBytes > limit) {
      break;
    }
    cut += character;
    bytes += characterBytes;
  }
  return cut;
}

// Keeps the shape of a message (tool, field and node names, the words) and drops the values: URLs, quoted text, emails,
// secrets, paths and numbers. When unsure it redacts more.
export function normalizeProblemMessage(rawText) {
  const redacted = String(rawText ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .replace(URL_PATTERN, '<url>')
    .replace(QUOTED_PATTERN, keepShortIdentifiers)
    .replace(KEPT_OR_UNBALANCED_PATTERN, (match, kept) => kept ?? '<value>')
    .replace(/[\u0001\u0002]/g, '')
    .replace(EMAIL_PATTERN, '<email>')
    .replace(AUTHORIZATION_PATTERN, '<token>')
    .replace(JWT_PATTERN, '<token>')
    .replace(KEY_PREFIX_PATTERN, '<token>')
    .replace(LONG_RUN_PATTERN, '<token>')
    .replace(PATH_PATTERN, '<path>')
    .replace(NUMBER_PATTERN, '<n>')
    .replace(/\s+/g, ' ')
    .trim();
  return cutToByteLimit(redacted, MAX_PROBLEM_MESSAGE_BYTES);
}

export function assertProblemReportPath(reportPath) {
  if (typeof reportPath !== 'string' || !isAbsolute(reportPath)) {
    throw new Error(`CRUCIBLE_${PROBLEM_REPORT_ENVIRONMENT_VARIABLE} must be an absolute file path, such as /home/me/crucible-problems.json. Got ${JSON.stringify(reportPath)}.`);
  }
  let stats;
  try {
    stats = lstatSync(reportPath);
  } catch {
    return;
  }
  if (stats.isSymbolicLink() || stats.isDirectory()) {
    throw new Error(`CRUCIBLE_${PROBLEM_REPORT_ENVIRONMENT_VARIABLE} must name a regular file, not a ${stats.isDirectory() ? 'directory' : 'symbolic link'}. Pass a new file path in a folder you own, such as ${join(dirname(reportPath), 'crucible-problems.json')}.`);
  }
}

function targetIsSymbolicLink(reportPath) {
  try {
    return lstatSync(reportPath).isSymbolicLink();
  } catch {
    return false;
  }
}

function randomSuffix() {
  return randomBytes(8).toString('hex');
}

function writeNewFile(temporaryPath, text) {
  const descriptor = openSync(temporaryPath, 'wx', 0o600);
  try {
    writeSync(descriptor, text);
  } finally {
    closeSync(descriptor);
  }
}

// The temp file sits in the same folder so the rename is atomic: a reader sees the old report or the new one. It is
// created exclusively with a random name, so a planted symbolic link is never written through; a clash gets one new name.
export function replaceFileAtomically(reportPath, text, nextSuffix = randomSuffix) {
  if (targetIsSymbolicLink(reportPath)) {
    console.error('Crucible problem report skipped: the target became a symbolic link.');
    return;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const temporaryPath = join(dirname(reportPath), `.${basename(reportPath)}.${nextSuffix()}.tmp`);
    try {
      writeNewFile(temporaryPath, text);
    } catch (error) {
      if (error.code === 'EEXIST' && attempt === 0) {
        continue;
      }
      console.error(`Crucible problem report write failed: ${error.message}`);
      return;
    }
    try {
      renameSync(temporaryPath, reportPath);
    } catch (error) {
      console.error(`Crucible problem report write failed: ${error.message}`);
      try {
        unlinkSync(temporaryPath);
      } catch {
        // Already gone.
      }
    }
    return;
  }
}

const pendingFlushes = new Set();
let exitHandlerInstalled = false;

function flushAllAtExit() {
  for (const flush of pendingFlushes) {
    flush();
  }
}

function installExitHandler() {
  if (!exitHandlerInstalled) {
    exitHandlerInstalled = true;
    process.on('exit', flushAllAtExit);
  }
}

// One report per server run: failures grouped by tool and message shape, counted by call number (never by time), so the
// same calls always write the same final bytes. At most MAX_PROBLEM_ENTRIES groups are kept; the rest only add to
// otherFailedCalls. The file is written every FAILURES_PER_WRITE failures, after WRITE_DELAY_MS, and at process exit;
// recorder.flush() writes at once.
export function createProblemReporter(reportPath) {
  if (!reportPath) {
    return null;
  }
  assertProblemReportPath(reportPath);
  const groups = new Map();
  let calls = 0;
  let failedCalls = 0;
  let otherFailedCalls = 0;
  let failuresSinceWrite = 0;
  let timer = null;

  function buildReport() {
    const problems = [...groups.values()].sort((first, second) => second.count - first.count || first.firstCall - second.firstCall);
    return { version: 1, calls, failedCalls, otherFailedCalls, problems };
  }

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (failuresSinceWrite === 0) {
      return;
    }
    failuresSinceWrite = 0;
    replaceFileAtomically(reportPath, `${JSON.stringify(buildReport(), null, 2)}\n`);
  }

  function recordCall(toolName, failure) {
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
    failuresSinceWrite += 1;
    if (failuresSinceWrite >= FAILURES_PER_WRITE) {
      flush();
    } else if (!timer) {
      timer = setTimeout(flush, WRITE_DELAY_MS);
      timer.unref?.();
    }
  }

  recordCall.flush = flush;
  pendingFlushes.add(flush);
  installExitHandler();
  return recordCall;
}
