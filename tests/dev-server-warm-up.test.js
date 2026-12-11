import assert from 'node:assert/strict';
import test from 'node:test';
import { warmUpModules } from './helpers/dev-server-browser.js';

const ENTRY = '/src/renderer.js';

function serverWithStaleDependency(staleAnswers) {
  const requests = [];
  let remainingStaleAnswers = staleAnswers;
  async function requestModule(origin, path) {
    requests.push(path);
    if (path === ENTRY) {
      const hash = remainingStaleAnswers > 0 ? 'old' : 'new';
      return { status: 200, text: `import "/node_modules/.vite/deps/dependency.js?v=${hash}";` };
    }
    if (path.endsWith('v=old')) {
      remainingStaleAnswers -= 1;
      return { status: 504, text: '' };
    }
    return { status: 200, text: '' };
  }
  return { requests, requestModule };
}

test('warm-up walks again from the entry when a dependency URL went stale', async () => {
  const { requests, requestModule } = serverWithStaleDependency(1);
  await warmUpModules(1, requestModule);
  assert.deepEqual(requests, [
    ENTRY,
    '/node_modules/.vite/deps/dependency.js?v=old',
    ENTRY,
    '/node_modules/.vite/deps/dependency.js?v=new',
    ENTRY,
  ]);
});

test('warm-up gives up with a clear error when the dependency stays stale', async () => {
  const { requestModule } = serverWithStaleDependency(Infinity);
  await assert.rejects(() => warmUpModules(1, requestModule), /kept answering 504 .* through 4 warm-up walks/);
});

test('warm-up still refuses any other failing status at once', async () => {
  const requestModule = async () => ({ status: 500, text: '' });
  await assert.rejects(() => warmUpModules(1, requestModule), /answered 500 for \/src\/renderer\.js while warming up/);
});
