import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const supportPath = 'src/glaze-webgpu-support.js';
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

// Include the specialized checks (glass, texture descriptors, etc.) as well as the public rule tables.
function inventory(load) {
  const support = load(supportPath);
  const fields = [];
  const issues = [];
  for (const [, table, body] of support.matchAll(/const (\w+_RULES)\s*=\s*Object\.freeze\(\{([\s\S]*?)\n\}\);/g)) {
    for (const [, field, rule] of body.matchAll(/^\s*(\w+):\s*(\w+)/gm)) {
      if (rule !== 'DRAWN' && rule !== 'IGNORED') fields.push(table + '.' + field);
    }
  }
  const helpers = [...support.matchAll(/from '\.\/(glaze-webgpu-[\w-]+\.js)'/g)].map(match => 'src/' + match[1]);
  for (const path of [supportPath, ...helpers]) {
    for (const line of load(path).split('\n')) {
      if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;
      const reference = line.match(/\(#(\d+)\)['"\x60]/);
      if (reference) issues.push(reference[1]);
      else if (/refuse\(['"\x60]|reasons\.push\(['"\x60]|return \[?['"\x60].*WebGL2/.test(line)) {
        assert.fail(path + ' needs a trailing (#issue) on the fallback: ' + line.trim());
      }
    }
  }
  return { fields, issues };
}

function checkFallbacks(current, base, openIssues) {
  const added = current.fields.filter(field => !base.fields.includes(field));
  assert.deepEqual(added, [], 'Implement these fields on both backends: ' + added.join(', '));
  assert.ok(current.issues.length <= base.issues.length, 'The WebGPU fallback list grew. Implement the missing behavior on both backends.');
  const closed = [...new Set(current.issues)].filter(number => !openIssues.has(number));
  assert.deepEqual(closed, [], 'Remove the fallback or link an open porting issue in place of: ' + closed.join(', '));
}

test('WebGPU fallbacks include conditional map rules and the specialized checks', () => {
  const current = inventory(read);
  assert.ok(current.fields.length > 0);
  const fixture = {
    'src/glaze-webgpu-support.js': [
      "import { check } from './glaze-webgpu-maps.js';",
      'const EFFECT_RULES = Object.freeze({',
      '  bloom: DRAWN,',
      '  map: TEXTURE_MAP,',
      '});',
    ].join('\n'),
    'src/glaze-webgpu-maps.js': "return 'unsupported format (#4360)';",
  };
  assert.deepEqual(inventory(path => fixture[path]), { fields: ['EFFECT_RULES.map'], issues: ['4360'] });
});

test('a port can shrink the fallback list but cannot trade one field for another or cite closed issues', () => {
  const base = { fields: ['material.map'], issues: ['4360'] };
  const open = new Set(base.issues);
  checkFallbacks({ fields: [], issues: [] }, base, open);
  assert.throws(() => checkFallbacks({ ...base, fields: ['option.depth'] }, base, open), /option.depth/);
  assert.throws(() => checkFallbacks({ ...base, issues: ['4360', '4360'] }, base, open), /list grew/);
  assert.throws(() => checkFallbacks(base, base, new Set()), /4360/);
  assert.throws(() => inventory(() => "reasons.push('needs WebGL2');"), /trailing/);
});

// Only the pull request job supplies the open issue numbers and the first parent of the tested merge.
if (process.env.WEBGPU_OPEN_ISSUES_FILE) {
  test('WebGPU fallbacks only shrink and every reference points to an open issue', () => {
    const base = process.env.SIZE_BASE_REF;
    assert.match(base, /^[a-f0-9]{40}$/);
    const open = new Set(readFileSync(process.env.WEBGPU_OPEN_ISSUES_FILE, 'utf8').trim().split(/\s+/));
    const previous = inventory(path => execFileSync('git', ['show', base + ':' + path], { encoding: 'utf8' }));
    checkFallbacks(inventory(read), previous, open);
  });
}
