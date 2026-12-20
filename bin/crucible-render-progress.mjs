const RETRYABLE = new Set(['failed', 'cancelled', 'interrupted']);

// Scope duplicate detection to this agent run. Explicit sessions and the current
// implicit one refer to the same job when they select the same snapshot.
export function createRenderProgress(enabled, stringify) {
  const submissions = new Map();
  function key(input, activeSession) {
    return stringify({ ...input, sessionId: input.sessionId ?? activeSession });
  }

  function duplicate(input, activeSession) {
    const job = submissions.get(key(input, activeSession));
    if (!job) return null;
    const nextTool = job.state === 'completed' ? 'scene_render_result' : 'scene_render_status';
    return {
      jobId: job.jobId,
      state: job.state,
      message: 'This snapshot was already submitted. Keep its jobId.',
      ...(enabled.has(nextTool) ? { nextTool } : {}),
    };
  }

  function record(name, input, result, activeSession) {
    if (!name.startsWith('scene_render_') || !result) return;
    if (name === 'scene_render_submit' && result.jobId && !RETRYABLE.has(result.state)) {
      submissions.set(key(input, activeSession), { jobId: result.jobId, state: result.state });
      return;
    }
    for (const [signature, job] of submissions) {
      if (job.jobId !== input.jobId) continue;
      if (name === 'scene_render_release' || RETRYABLE.has(result.state)) submissions.delete(signature);
      else if (name === 'scene_render_result') job.state = 'completed';
      else if (result.state) job.state = result.state;
    }
  }
  return { duplicate, record };
}

// A fresh turn that only needs to collect a finished render can use this
// receipt without replaying the recipe, settings or previous image bytes.
export function completedRenderReceipt(status) {
  if (!status?.jobId || status.state !== 'completed') return null;
  return {
    jobId: status.jobId,
    state: status.state,
    ...(status.nextTool === 'scene_render_result' ? { nextTool: status.nextTool } : {}),
  };
}
