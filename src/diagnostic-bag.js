// Multi-error collector with severity ranking, deduplication, node-level ignore suppression, and Top-N output.
// Pure CPU with zero renderer or DOM dependencies so MCP validation, agent diagnostics, and Wave 1/2 packages share it.

export const DIAGNOSTIC_SEVERITIES = Object.freeze(['error', 'warning', 'info']);
export const DEFAULT_MAX_FINDINGS = 5;

const SEVERITY_RANK = Object.freeze({
  error: 0,
  warning: 1,
  info: 2,
});

function validatePositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${String(value)}.`);
  }
  return value;
}

function normalizeIgnoreMap(ignore) {
  if (!ignore) {
    return null;
  }
  if (ignore instanceof Map) {
    return ignore;
  }
  if (typeof ignore === 'object' && !Array.isArray(ignore)) {
    return new Map(Object.entries(ignore));
  }
  throw new TypeError('DiagnosticBag ignore must be a Map or plain object mapping node IDs to ignore rules.');
}

function ruleMatches(rule, code, peerNodeId) {
  if (typeof rule === 'string') {
    return rule === '*' || rule === code;
  }
  if (!rule || typeof rule !== 'object') {
    return false;
  }
  const codeMatches = rule.code === '*' || rule.code === code;
  if (!codeMatches) {
    return false;
  }
  if (rule.peer === undefined) {
    return true;
  }
  return rule.peer === peerNodeId;
}

function isSuppressed(ignoreMap, nodeId, code, peerNodeId) {
  if (!ignoreMap || !nodeId) {
    return false;
  }
  const rules = ignoreMap.get(nodeId);
  if (!Array.isArray(rules) || rules.length === 0) {
    return false;
  }
  return rules.some(rule => ruleMatches(rule, code, peerNodeId));
}

function dedupeKeyOf(finding) {
  return [
    finding.code,
    finding.severity,
    finding.node_id ?? '',
    finding.peer_node_id ?? '',
    finding.path ?? '',
    finding.message,
  ].join('|');
}

function publicFinding(record) {
  const output = {
    code: record.code,
    severity: record.severity,
    message: record.message,
  };
  if (record.node_id !== undefined) {
    output.node_id = record.node_id;
  }
  if (record.peer_node_id !== undefined) {
    output.peer_node_id = record.peer_node_id;
  }
  if (record.path !== undefined) {
    output.path = record.path;
  }
  if (record.measured !== undefined) {
    output.measured = record.measured;
  }
  if (record.fix_hint !== undefined) {
    output.fix_hint = record.fix_hint;
  }
  return output;
}

function compareRecords(left, right) {
  const severityDelta = SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity];
  if (severityDelta !== 0) {
    return severityDelta;
  }
  const priorityDelta = right.priority - left.priority;
  if (priorityDelta !== 0) {
    return priorityDelta;
  }
  return left.order - right.order;
}

/**
 * Create a bounded diagnostic collector.
 * Set `failFast: true` when bridging legacy callers that expect the first error to throw immediately.
 */
export function createDiagnosticBag({
  maxFindings = DEFAULT_MAX_FINDINGS,
  ignore = null,
  failFast = false,
  deduplicate = true,
} = {}) {
  const defaultLimit = validatePositiveInteger(maxFindings, 'maxFindings');
  const ignoreMap = normalizeIgnoreMap(ignore);
  const records = [];
  const seen = new Set();
  let suppressed = 0;
  let nextOrder = 0;

  function add(entry) {
    if (!entry || typeof entry !== 'object') {
      throw new TypeError('Diagnostic entry must be an object.');
    }
    const code = entry.code ?? entry.kind;
    if (typeof code !== 'string' || !code.trim()) {
      throw new TypeError('Diagnostic entry requires a non-empty code or kind string.');
    }
    const severity = entry.severity ?? 'error';
    if (!Object.hasOwn(SEVERITY_RANK, severity)) {
      throw new RangeError(`Diagnostic severity must be one of ${DIAGNOSTIC_SEVERITIES.join(', ')}, got ${String(severity)}.`);
    }
    const message = entry.message;
    if (typeof message !== 'string' || !message.trim()) {
      throw new TypeError('Diagnostic entry requires a non-empty message string.');
    }
    const priority = entry.priority ?? 0;
    if (typeof priority !== 'number' || !Number.isFinite(priority)) {
      throw new RangeError('Diagnostic priority must be a finite number.');
    }
    const nodeId = entry.node_id ?? entry.target;
    const peerNodeId = entry.peer_node_id ?? entry.peer;
    const fixHint = entry.fix_hint ?? entry.fix;

    if (isSuppressed(ignoreMap, nodeId, code, peerNodeId)) {
      suppressed++;
      return false;
    }

    const record = {
      code,
      severity,
      message,
      priority,
      order: nextOrder++,
      ...(nodeId !== undefined ? { node_id: nodeId } : {}),
      ...(peerNodeId !== undefined ? { peer_node_id: peerNodeId } : {}),
      ...(entry.path !== undefined ? { path: entry.path } : {}),
      ...(entry.measured !== undefined ? { measured: entry.measured } : {}),
      ...(fixHint !== undefined ? { fix_hint: fixHint } : {}),
      ...(entry.cause instanceof Error ? { cause: entry.cause } : {}),
    };

    if (deduplicate) {
      const key = dedupeKeyOf(record);
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
    }

    records.push(record);
    if (failFast && severity === 'error') {
      throw record.cause ?? new RangeError(`${code}: ${message}`);
    }
    return true;
  }

  function addError(code, fields = {}) {
    return add({ ...fields, code, severity: 'error' });
  }

  function addWarning(code, fields = {}) {
    return add({ ...fields, code, severity: 'warning' });
  }

  function addInfo(code, fields = {}) {
    return add({ ...fields, code, severity: 'info' });
  }

  function capture(operation, fallbackCode = 'INVALID_PARAM', context = {}) {
    try {
      return { ok: true, value: operation() };
    } catch (error) {
      if (failFast) {
        throw error;
      }
      add({
        code: error?.code && typeof error.code === 'string' ? error.code : fallbackCode,
        severity: 'error',
        message: error instanceof Error ? error.message : String(error),
        ...context,
        cause: error instanceof Error ? error : undefined,
      });
      return { ok: false, error };
    }
  }

  function merge(source) {
    if (!source) {
      return;
    }
    if (typeof source.all === 'function') {
      for (const item of source.all()) {
        add(item);
      }
      if (typeof source.suppressedCount === 'number') {
        suppressed += source.suppressedCount;
      }
      return;
    }
    if (Array.isArray(source)) {
      for (const item of source) {
        add(item);
      }
      return;
    }
    throw new TypeError('DiagnosticBag.merge expects another DiagnosticBag or an array of diagnostic entries.');
  }

  function sortedRecords() {
    return [...records].sort(compareRecords);
  }

  function counts() {
    let errors = 0;
    let warnings = 0;
    let info = 0;
    for (const record of records) {
      if (record.severity === 'error') {
        errors++;
      } else if (record.severity === 'warning') {
        warnings++;
      } else {
        info++;
      }
    }
    return { errors, warnings, info, suppressed, total: records.length };
  }

  function top(limit = defaultLimit) {
    const cap = validatePositiveInteger(limit, 'limit');
    return sortedRecords().slice(0, cap).map(publicFinding);
  }

  function all() {
    return sortedRecords().map(publicFinding);
  }

  function toResult({ stage = 'validate', maxFindings: limit = defaultLimit } = {}) {
    const cap = validatePositiveInteger(limit, 'maxFindings');
    const summary = counts();
    const findings = top(cap);
    return {
      ok: summary.errors === 0,
      stage,
      counts: {
        errors: summary.errors,
        warnings: summary.warnings,
        info: summary.info,
        suppressed: summary.suppressed,
        truncated: Math.max(0, summary.total - findings.length),
      },
      findings,
    };
  }

  function throwIfErrors() {
    const firstError = sortedRecords().find(record => record.severity === 'error');
    if (!firstError) {
      return;
    }
    if (firstError.cause instanceof Error) {
      throw firstError.cause;
    }
    const error = new RangeError(`${firstError.code}: ${firstError.message}`);
    error.code = firstError.code;
    throw error;
  }

  return Object.freeze({
    add,
    addError,
    addWarning,
    addInfo,
    capture,
    merge,
    top,
    all,
    toResult,
    throwIfErrors,
    get hasErrors() {
      return records.some(record => record.severity === 'error');
    },
    get size() {
      return records.length;
    },
    get suppressedCount() {
      return suppressed;
    },
    get counts() {
      return counts();
    },
  });
}
