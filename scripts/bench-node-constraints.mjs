// Times one constraint evaluator sample: npm run bench:constraints
// Each hierarchy is a tree where every node has up to 50 children, and every constraint is a copy_location between
// two nodes spread across the tree. The table shows the mean time of 30 samples after a short warm-up.
import { performance } from 'node:perf_hooks';
import { createNodeConstraintEvaluator, normalizeConstraints } from '../src/node-constraints.js';

const BRANCHING = 50;
const NODE_COUNTS = [200, 500, 2000];
const CONSTRAINT_COUNTS = [1, 8, 32];
const SAMPLES = 30;
const WARMUP = 5;

function createHierarchy(nodeCount) {
  return Array.from({ length: nodeCount }, (_, index) => ({
    id: `node-${index}`,
    parent: index === 0 ? null : `node-${Math.floor((index - 1) / BRANCHING)}`,
    translation: [index % 7, (index % 5) * 0.5, (index % 3) * 0.25],
    rotation: [0, 0, 0, 1],
    scale: [1, 1, 1],
  }));
}

function createConstraints(nodeCount, constraintCount) {
  const stride = Math.max(1, Math.floor(nodeCount / (constraintCount + 1)));
  return Array.from({ length: constraintCount }, (_, index) => ({
    type: 'copy_location',
    node: `node-${(index + 1) * stride}`,
    target: `node-${nodeCount - 1 - index}`,
  }));
}

function measure(nodeCount, constraintCount) {
  const hierarchy = createHierarchy(nodeCount);
  const ids = new Set(hierarchy.map(node => node.id));
  const constraints = normalizeConstraints(createConstraints(nodeCount, constraintCount), ids, ids);
  const evaluator = createNodeConstraintEvaluator({ hierarchy, constraints });
  for (let sample = 0; sample < WARMUP; sample += 1) evaluator.evaluate(sample / 30);
  const started = performance.now();
  for (let sample = 0; sample < SAMPLES; sample += 1) evaluator.evaluate(sample / 30);
  return (performance.now() - started) / SAMPLES;
}

const lines = ['| nodes | constraints | mean ms per sample |', '| ---: | ---: | ---: |'];
for (const nodeCount of NODE_COUNTS) {
  for (const constraintCount of CONSTRAINT_COUNTS) {
    lines.push(`| ${nodeCount} | ${constraintCount} | ${measure(nodeCount, constraintCount).toFixed(3)} |`);
  }
}
console.log(lines.join('\n'));
