import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isTransientBootFailure,
  openStudio,
  resolveViteServerEntry,
  waitForStudioReady,
  warmUpStudioModules,
} from '../scripts/studio-layout-audit.mjs';

const STUDIO_ENTRY = '/bench/studio/main.js';

function serverWithStaleStudioDep(staleAnswers) {
  const requests = [];
  let remainingStale = staleAnswers;
  async function requestModule(origin, path) {
    requests.push(path);
    if (path === STUDIO_ENTRY) {
      const version = remainingStale > 0 ? 'old' : 'new';
      return { status: 200, text: `import "/node_modules/.vite/deps/gl-matrix.js?v=${version}";` };
    }
    if (path.endsWith('v=old')) {
      remainingStale -= 1;
      return { status: 504, text: '' };
    }
    return { status: 200, text: '' };
  }
  return { requests, requestModule };
}

test('Studio dev server uses the Vite 8.4 lock-safe helper entry when present (#4212)', () => {
  const entry = resolveViteServerEntry();
  assert.match(entry.replaceAll('\\', '/'), /tests\/helpers\/vite-dev-server\.mjs$/);
});

test('Studio module warm-up walks again from bench/studio/main.js when a dep returns 504 (#4212)', async () => {
  const { requests, requestModule } = serverWithStaleStudioDep(1);
  await warmUpStudioModules('http://127.0.0.1:4173', requestModule);
  assert.deepEqual(requests, [
    STUDIO_ENTRY,
    '/node_modules/.vite/deps/gl-matrix.js?v=old',
    STUDIO_ENTRY,
    '/node_modules/.vite/deps/gl-matrix.js?v=new',
    STUDIO_ENTRY,
  ]);
});

test('Studio module warm-up fails clearly when 504 responses never settle (#4212)', async () => {
  const { requestModule } = serverWithStaleStudioDep(Infinity);
  await assert.rejects(
    () => warmUpStudioModules('http://127.0.0.1:4173', requestModule),
    /kept answering 504 .* through 4 warm-up walks/,
  );
});

test('waitForStudioReady fails immediately with page diagnostics on a Studio boot error instead of timing out (#4212)', async () => {
  const fakePage = {
    async waitForFunction() {
      return { jsonValue: async () => ({ state: 'error', message: 'Failed to fetch dynamically imported module: /src/agent-physics.js' }) };
    },
    async evaluate() {
      return null;
    },
  };
  await assert.rejects(
    () => waitForStudioReady(fakePage, { problems: ['console error: TypeError: Failed to fetch dynamically imported module'] }),
    /Studio failed to start: Failed to fetch dynamically imported module.*console error:/s,
  );
});

test('waitForStudioReady fails immediately when a 504 dep response already broke script loading (#4212)', async () => {
  let waited = false;
  const fakePage = {
    async waitForFunction() {
      waited = true;
      return { jsonValue: async () => ({ state: 'ready' }) };
    },
    async evaluate() {
      return null;
    },
  };
  await assert.rejects(
    () => waitForStudioReady(fakePage, { problems: ['response 504: http://127.0.0.1:5173/node_modules/.vite/deps/gl-matrix.js?v=old'] }),
    /Studio module request failed before boot completed.*response 504:/s,
  );
  assert.equal(waited, false, 'does not hang in waitForFunction once a 504 prevented boot');
});

test('openStudio retries once on a transient Vite 504 boot error and closes context on permanent failure (#4212)', async () => {
  const listeners = new Map();
  let gotoCount = 0;
  let closed = 0;
  const makeBrowser = ({ recoverOnSecondAttempt }) => ({
    async newContext() {
      return {
        async addInitScript() {},
        async close() {
          closed += 1;
        },
        async newPage() {
          return {
            on(event, handler) {
              listeners.set(event, handler);
            },
            async goto() {
              gotoCount += 1;
              if (gotoCount === 1 || !recoverOnSecondAttempt) {
                listeners.get('response')?.({
                  status: () => 504,
                  url: () => 'http://127.0.0.1:5173/node_modules/.vite/deps/gl-matrix.js?v=old',
                });
              }
            },
            async waitForFunction() {
              return { jsonValue: async () => ({ state: 'ready' }) };
            },
            async addStyleTag() {},
            async evaluate() {
              return null;
            },
            async waitForTimeout() {},
          };
        },
      };
    },
  });

  const recovered = await openStudio(makeBrowser({ recoverOnSecondAttempt: true }), 'http://127.0.0.1:5173', 'dark');
  assert.equal(gotoCount, 2, 'retries once after a transient 504');
  assert.equal(closed, 0, 'keeps context open when the retry succeeds');
  assert.ok(recovered.page);

  gotoCount = 0;
  await assert.rejects(
    () => openStudio(makeBrowser({ recoverOnSecondAttempt: false }), 'http://127.0.0.1:5173', 'dark'),
    /response 504:/,
  );
  assert.equal(gotoCount, 2, 'stops after the retry limit');
  assert.equal(closed, 1, 'closes the browser context when openStudio fails');
  assert.equal(isTransientBootFailure(new Error('WebGL2 unavailable'), []), false);
  assert.equal(isTransientBootFailure(new Error('Failed to fetch dynamically imported module'), []), true);
});
