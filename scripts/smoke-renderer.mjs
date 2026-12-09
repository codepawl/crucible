// The gpu backend means a hardware renderer, whichever vendor made it: an NVIDIA card on the Windows runner, Apple
// Metal on a Mac. What must never happen is the gpu backend falling back to the software renderer unnoticed, or
// the cpu backend using hardware.
import assert from 'node:assert/strict';

const SOFTWARE_RENDERER = /SwiftShader|llvmpipe|Software/i;

export function assertRendererMatchesBackend(graphics, backend) {
  assert.equal(typeof graphics, 'string');
  assert.ok(graphics.length > 0, 'the render reports which renderer drew it');
  if (backend === 'gpu') {
    assert.doesNotMatch(graphics, SOFTWARE_RENDERER, 'the gpu backend drew with a software renderer');
  } else {
    assert.match(graphics, /SwiftShader/i);
  }
}
