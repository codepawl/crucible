import test from 'node:test';
import assert from 'node:assert/strict';
import { completedRenderReceipt, createRenderProgress } from '../bin/crucible-render-progress.mjs';

test('only the submitted session and settings are guarded until failure, cancellation or release', () => {
  const input = { expectedRevision: 4, settings: { width: 128 } };
  const queue = createRenderProgress(new Set(['scene_render_status']), JSON.stringify);
  const jobId = 'current';
  for (const state of ['failed', 'cancelled', 'interrupted', 'released']) {
    queue.record('scene_render_submit', input, { jobId, state: 'queued' }, 'a');
    assert.equal(queue.duplicate(input, 'b'), null);
    assert.equal(queue.duplicate({ ...input, settings: { width: 256 } }, 'a'), null);
    assert.equal(queue.duplicate({ ...input, sessionId: 'a' }, 'b').nextTool, 'scene_render_status');
    queue.record('scene_render_status', { jobId: 'other' }, { state: 'failed' });
    assert.equal(queue.duplicate(input, 'a').jobId, jobId);
    queue.record('scene_render_result', { jobId }, { artifacts: [] });
    assert.equal(queue.duplicate(input, 'a').nextTool, undefined);
    queue.record(state === 'released' ? 'scene_render_release' : 'scene_render_status', { jobId }, { state });
    assert.equal(queue.duplicate(input, 'a'), null);
  }
});

test('completed render receipts keep only actionable identifiers and never guess a missing tool', () => {
  assert.equal(completedRenderReceipt({ state: 'running', jobId: 'a' }), null);
  const status = { jobId: 'a', state: 'completed' };
  assert.deepEqual(completedRenderReceipt({ ...status, artifacts: ['file.png'] }), status);
  const receipt = { ...status, nextTool: 'scene_render_result' };
  assert.deepEqual(completedRenderReceipt({ ...receipt, frames: 12 }), receipt);
});
