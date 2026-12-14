// Rule registry, severity/priority defaults, thresholds, and node-level lint_ignore extraction.
// Pure CPU, zero DOM/WebGL imports.

export const LINTER_RULES = Object.freeze({
  UNKNOWN_REF: Object.freeze({ stage: 'compiler', severity: 'error', priority: 100, defaultEnabled: true }),
  CYCLIC_CONSTRAINT: Object.freeze({ stage: 'compiler', severity: 'error', priority: 95, defaultEnabled: true }),
  CONFLICTING_CONSTRAINTS: Object.freeze({ stage: 'compiler', severity: 'error', priority: 92, defaultEnabled: true }),
  INVALID_PARAM: Object.freeze({ stage: 'compiler', severity: 'error', priority: 90, defaultEnabled: true }),
  EMPTY_CSG_RESULT: Object.freeze({ stage: 'compiler', severity: 'error', priority: 85, defaultEnabled: true }),
  NON_MANIFOLD: Object.freeze({ stage: 'compiler', severity: 'error', priority: 80, defaultEnabled: true }),
  INVERTED_NORMALS: Object.freeze({ stage: 'compiler', severity: 'error', priority: 75, defaultEnabled: true }),
  SELF_INTERSECTION: Object.freeze({ stage: 'compiler', severity: 'error', priority: 70, defaultEnabled: false }),
  PENETRATION: Object.freeze({ stage: 'linter', severity: 'warning', priority: 60, defaultEnabled: true }),
  FLOATING: Object.freeze({ stage: 'linter', severity: 'warning', priority: 55, defaultEnabled: true }),
  OUT_OF_BOUNDS: Object.freeze({ stage: 'linter', severity: 'warning', priority: 50, defaultEnabled: true }),
  UNSTABLE_COM: Object.freeze({ stage: 'linter', severity: 'warning', priority: 45, defaultEnabled: false }),
  POLY_BUDGET: Object.freeze({ stage: 'linter', severity: 'warning', priority: 40, defaultEnabled: true }),
  SCALE_ANOMALY: Object.freeze({ stage: 'linter', severity: 'warning', priority: 35, defaultEnabled: true }),
});

export const DEFAULT_LINTER_OPTIONS = Object.freeze({
  maxFindings: 5,
  penetrationToleranceMeters: 0.012,
  floatingToleranceMeters: 0.025,
  contactToleranceMeters: 0.025,
  maxWorldCoordinateMeters: 10_000,
  minSolidExtentMeters: 0.001,
  maxSolidExtentMeters: 1_000,
  collapsedThicknessMeters: 1e-4,
  collapsedAspectRatio: 10_000,
  maxNodeTriangles: 200_000,
  maxSceneTriangles: 500_000,
  maxCheckedParts: 128,
  maxTrianglePairsPerPair: 50_000,
  rules: Object.freeze({
    unknownRef: true,
    cyclicConstraint: true,
    conflictingConstraints: true,
    invalidParam: true,
    emptyCsgResult: true,
    nonManifold: true,
    invertedNormals: true,
    selfIntersection: false,
    penetration: true,
    floating: true,
    outOfBounds: true,
    polyBudget: true,
    scaleAnomaly: true,
    unstableCom: false,
  }),
});

export function resolveLinterOptions(options = {}) {
  return {
    ...DEFAULT_LINTER_OPTIONS,
    ...options,
    rules: {
      ...DEFAULT_LINTER_OPTIONS.rules,
      ...(options.rules ?? {}),
    },
  };
}

/** Merge node-level `lint_ignore` declarations (string or rule array on `node.lint_ignore` / `node.properties.lint_ignore`) with caller overrides. */
export function extractIgnoreMap(recipe, extraIgnore = null) {
  const merged = new Map();
  const normalizeRules = value => {
    if (typeof value === 'string') {
      return value.split(',').map(entry => entry.trim()).filter(Boolean);
    }
    return Array.isArray(value) ? value : [];
  };
  const append = (nodeId, rules) => {
    const normalized = normalizeRules(rules);
    if (!nodeId || normalized.length === 0) {
      return;
    }
    const existing = merged.get(nodeId) ?? [];
    merged.set(nodeId, [...existing, ...normalized]);
  };
  for (const node of recipe?.nodes ?? []) {
    if (!node || typeof node.id !== 'string') {
      continue;
    }
    append(node.id, node.lint_ignore);
    append(node.id, node.properties?.lint_ignore);
  }
  if (extraIgnore instanceof Map) {
    for (const [nodeId, rules] of extraIgnore) {
      append(nodeId, rules);
    }
  } else if (extraIgnore && typeof extraIgnore === 'object') {
    for (const [nodeId, rules] of Object.entries(extraIgnore)) {
      append(nodeId, rules);
    }
  }
  return merged.size > 0 ? merged : null;
}

export function matchesIgnoreRule(ignoreMap, nodeId, code, peerNodeId = undefined) {
  if (!ignoreMap || !nodeId) {
    return false;
  }
  const rules = ignoreMap.get(nodeId);
  if (!Array.isArray(rules) || rules.length === 0) {
    return false;
  }
  return rules.some(rule => {
    if (typeof rule === 'string') {
      return rule === '*' || rule === code;
    }
    if (!rule || typeof rule !== 'object') {
      return false;
    }
    if (rule.code !== '*' && rule.code !== code) {
      return false;
    }
    return rule.peer === undefined || rule.peer === peerNodeId;
  });
}

export function roundMeters(value) {
  return Math.round(value * 10_000) / 10_000;
}
