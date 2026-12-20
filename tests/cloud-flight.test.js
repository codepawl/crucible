import assert from 'node:assert/strict';
import test from 'node:test';
import { withDevServerPage } from './helpers/dev-server-browser.js';

// Orthographic flight through clear air keeps every ray on the same line.
// Only its starting point changes. A moving lattice makes cloud edges pulse.
test('cloud samples stay fixed under forward travel on all three axes', async context => {
  await withDevServerPage(context, async page => {
    const measurements = await page.evaluate(async () => {
      const { CrucibleRenderer } = await import('/src/renderer.js');
      await import('/src/fog-shader.js');
      const canvas = document.createElement('canvas');
      canvas.width = 48;
      canvas.height = 48;
      canvas.style.cssText = 'width:48px;height:48px';
      document.body.append(canvas);
      const renderer = new CrucibleRenderer(canvas, [], { ground: false, hdr: true, depth: true, samples: 1, pixelRatio: 1 });
      const gl = renderer.context;
      const center = [3, -2, 5];
      const results = [];
      for (const [axis, size, sign] of [[2, [150, 50, 150], 1], [0, [40, 18, 32], -1], [1, [60, 2, 60], 1]]) {
        const cloud = { resolution: 32, layout: axis === 2 ? 'field' : 'bank', seed: 2 };
        const volume = { shape: 'grid', center, size, cloud, steps: 32, noiseAmount: 0.8, noiseOctaves: 3 };
        const up = axis === 1 ? [0, 0, -1] : [0, 1, 0];
        const camera = { target: center, up, projection: 'orthographic', orthographicHeight: Math.max(...size), near: 0.01, far: 500 };
        function draw(distance) {
          const eye = center.slice();
          eye[axis] += sign * distance;
          renderer.render({ ...camera, eye, environment: { world: true, ground: false, localVolumes: [volume] } });
          const pixels = new Uint8Array(48 * 48 * 4);
          gl.readPixels(0, 0, 48, 48, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return pixels.filter((_, i) => i % 4 === 1);
        }
        const far = draw(size[axis] / 2 + 30);
        const near = draw(size[axis] / 2 + 1);
        const difference = far.reduce((sum, v, i) => sum + Math.abs(v - near[i]), 0) / far.length;
        results.push({ axis, difference, range: Math.max(...far) - Math.min(...far), error: gl.getError() });
      }
      renderer.dispose();
      return results;
    });
    for (const { axis, difference, range, error } of measurements) {
      assert.equal(error, 0);
      assert.ok(range > 10, `empty render on axis ${axis}`);
      assert.ok(difference < 0.1, `axis ${axis} changed by ${difference} levels per pixel`);
    }
  });
});
