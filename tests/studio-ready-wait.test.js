import assert from 'node:assert/strict';
import test from 'node:test';
import { recordPageProblems, waitForStudioReady } from '../scripts/studio-layout-audit.mjs';

// A cold dev server can leave the first Studio load on its loading screen (#4212). These tests drive the wait with a stand-in
// page, so they need no browser.

function timeoutError() {
  const error = new Error('page.waitForFunction: Timeout exceeded.');
  error.name = 'TimeoutError';
  return error;
}

function fakePage({ readyOnAttempt, state = { studioPage: false, renderer: false, loading: 'pouring' } }) {
  const listeners = {};
  const page = {
    attempts: 0,
    reloads: 0,
    on(event, listener) {
      listeners[event] = listener;
    },
    emit(event, value) {
      listeners[event]?.(value);
    },
    async waitForFunction() {
      page.attempts += 1;
      if (page.attempts !== readyOnAttempt) throw timeoutError();
    },
    async reload() {
      page.reloads += 1;
    },
    async evaluate() {
      return state;
    },
  };
  return page;
}

test('a Studio that is ready at once is not reloaded', async () => {
  const page = fakePage({ readyOnAttempt: 1 });
  await waitForStudioReady(page, []);
  assert.equal(page.reloads, 0);
});

test('a Studio stuck on its first load is reloaded once and then counts as ready', async () => {
  const page = fakePage({ readyOnAttempt: 2 });
  await waitForStudioReady(page, []);
  assert.equal(page.reloads, 1);
  assert.equal(page.attempts, 2);
});

test('a Studio stuck after the reload fails with its state and what went wrong on each load', async () => {
  const page = fakePage({ readyOnAttempt: 0 });
  const problems = recordPageProblems(page);
  page.emit('response', { status: () => 504, url: () => 'http://127.0.0.1/node_modules/.vite/deps/gl-matrix.js' });
  await assert.rejects(waitForStudioReady(page, problems), error => {
    assert.match(error.message, /not ready 60 s after load nor 90 s after one reload/);
    assert.match(error.message, /"firstLoad":\{"state":\{"studioPage":false,"renderer":false,"loading":"pouring"\},"problems":\["HTTP 504: [^"]+gl-matrix\.js"\]\}/);
    assert.match(error.message, /"afterReload":\{"state":\{[^}]+\},"problems":\[\]\}/);
    return true;
  });
  assert.equal(page.reloads, 1);
});

test('an error that is not a timeout is thrown as it is, without a reload', async () => {
  const page = fakePage({ readyOnAttempt: 1 });
  page.waitForFunction = async () => {
    throw new Error('Target page, context or browser has been closed');
  };
  await assert.rejects(waitForStudioReady(page, []), /has been closed/);
  assert.equal(page.reloads, 0);
});

test('the page problems keep errors, failed requests and error responses, and stop at eight', () => {
  const page = fakePage({ readyOnAttempt: 1 });
  const problems = recordPageProblems(page);
  page.emit('pageerror', new Error('Failed to fetch dynamically imported module'));
  page.emit('console', { type: () => 'error', text: () => 'boom' });
  page.emit('console', { type: () => 'warning', text: () => 'ignored' });
  page.emit('requestfailed', { url: () => 'http://127.0.0.1/a.js', failure: () => ({ errorText: 'net::ERR_ABORTED' }) });
  page.emit('response', { status: () => 200, url: () => 'http://127.0.0.1/ok.js' });
  assert.deepEqual(problems, [
    'page error: Failed to fetch dynamically imported module',
    'console error: boom',
    'request failed: http://127.0.0.1/a.js (net::ERR_ABORTED)',
  ]);
  for (let index = 0; index < 10; index++) page.emit('console', { type: () => 'error', text: () => `more ${index}` });
  assert.equal(problems.length, 8);
});
