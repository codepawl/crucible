import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('depth modes draw intersecting films, high opaque ranks and GPU crowd poses', { skip: process.env.RENDER_TESTS !== '1', timeout: 180000 }, async () => {
  const { chromium } = await import('playwright');
  const { createServer } = await import('vite');
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-audio-output'],
  });
  try {
    const page = await browser.newPage();
    page.on('console', message => {
      if (message.type() === 'error' || message.text().includes('INVALID_')) console.error(message.text());
    });
    await page.route('**/flush-mode.html', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/flush-mode.html`);
    const results = await page.evaluate(async () => {
      const { CrucibleRenderer } = await import('/src/renderer.js');
      const { coplanarMode } = await import('/src/coplanar-overlap.js');
      const { installCrowdShader } = await import('/src/shaders.js');
      const { installRenderPasses } = await import('/src/render-passes.js');
      await import('/src/skinning.js');
      installCrowdShader('uniform float crowdEnabled; mat4 crowdTransform(){ mat4 pose = mat4(1.0); pose[3].z = time + float(gl_InstanceID); return pose; }');
      const identity = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      const red = [1, 0, 0];
      const blue = [0, 0, 1];
      function panel(name, color, slope = 0, opacity = 1) {
        const material = { tag: 'surface', roughness: 1, metallic: 0, emission: 0, color };
        if (opacity < 1) Object.assign(material, { alphaMode: 'blend', opacity });
        const geometry = {
          positions: new Float32Array([-1, -1, -slope, 1, -1, slope, 1, 1, slope, -1, 1, -slope]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        };
        return { name, material, geometry, matrix: identity(), castShadow: false };
      }
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'width:160px;height:128px';
      document.body.append(canvas);
      function draw(parts, mode, reversedDepth, times = [0], samples = 1) {
        const renderer = new CrucibleRenderer(canvas, parts, { resolveCoplanar: coplanarMode(mode), ground: false, pixelRatio: 1, depth: true, samples, reversedDepth });
        try {
          return times.map(time => {
            renderer.render({ eye: [0, 0, 3], target: [0, 0, 0], time, fov: 45 });
            const gl = renderer.context;
            const pixels = new Uint8Array(160 * 128 * 4);
            gl.readPixels(0, 0, 160, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            const read = x => [...pixels.slice((64 * 160 + x) * 4, (64 * 160 + x) * 4 + 3)];
            let gaps = 0;
            for (let y = 40; y < 88; y++) {
              for (let x = 48; x < 112; x++) {
                if (Math.abs(x - 80) < 3) continue;
                const index = (y * 160 + x) * 4;
                const back = pixels[index + (x < 80 ? 0 : 2)];
                const front = pixels[index + (x < 80 ? 2 : 0)];
                if (front <= back || back < 10) gaps++;
              }
            }
            return { error: gl.getError(), gaps, left: read(50), right: read(110), report: renderer.depthReport };
          });
        } finally {
          renderer.dispose();
        }
      }
      const output = [];
      for (const mode of ['realtime', 'accurate']) {
        for (const reversed of [false, 'auto']) {
          const sheets = [panel('red', red, 0.25, 0.55), panel('blue', blue, -0.25, 0.55)];
          const films = draw(sheets, mode, reversed)[0];
          const swapped = draw(sheets.reverse(), mode, reversed)[0];
          const tilted = [panel('red', red, 0.47, 0.55), panel('blue', blue, -0.47, 0.55)];
          const msaa = draw(tilted, mode, reversed, [0], 4)[0];
          const layers = Array.from({ length: 20 }, (_, index) => {
            const part = panel('film' + index, index === 19 ? blue : red, 0, 0.8);
            part.matrix[14] = index * 0.01;
            return part;
          });
          const thick = draw(layers.reverse(), mode, reversed)[0];
          // Only the left half touches the wall. Interleave both halves to force a temporary
          // index buffer on every frame, then verify both parts of the mesh survive a redraw.
          const wall = panel('half', red);
          wall.matrix[0] = 0.5;
          wall.matrix[12] = -0.5;
          const split = panel('split', blue);
          const { positions, normals } = split.geometry;
          const halves = [-0.5, 0.5].flatMap(center => [...positions].map((value, index) =>
            index % 3 === 0 ? center + value * 0.5 : value));
          split.geometry = {
            positions: new Float32Array(halves),
            normals: new Float32Array([...normals, ...normals]),
            indices: new Uint32Array([0, 1, 2, 4, 5, 6, 0, 2, 3, 4, 6, 7]),
          };
          const grouped = draw([wall, split], mode, reversed, [0, 1]);
          const stack = Array.from({ length: 40 }, (_, index) => panel('layer' + index, index === 39 ? blue : red));
          for (const part of stack) part.geometry = stack[0].geometry;
          const solid = draw(stack, mode, reversed)[0];
          for (const part of stack) part.material.aov = part.material.color;
          const idRenderer = installRenderPasses(new CrucibleRenderer(canvas, stack, {
            resolveCoplanar: coplanarMode(mode), ground: false, pixelRatio: 1, samples: 1, reversedDepth: reversed,
          }));
          let id;
          let aov;
          try {
            const pixels = await idRenderer.readObjectIds({ eye: [0, 0, 3], target: [0, 0, 0], time: 0, fov: 45 });
            id = pixels[(64 * 160 + 80) * 4];
            idRenderer.render({ eye: [0, 0, 3], target: [0, 0, 0], time: 0, fov: 45, pass: 'aov' });
            const gl = idRenderer.context;
            const color = new Uint8Array(4);
            gl.readPixels(80, 64, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, color);
            aov = [...color];
          } finally {
            idRenderer.dispose();
          }
          const tied = draw([panel('first', red, 0, 0.55), panel('last', blue, 0, 0.55)], mode, reversed, [0], 4)[0];
          const actor = panel('actor', blue);
          actor.crowd = { data: identity() };
          const crowd = draw([panel('wall', red), actor], mode, reversed, [0, -1, 0]);
          const neighbour = { ...actor, matrix: identity(), name: 'neighbour' };
          actor.matrix[12] = -4;
          const instanced = draw([panel('wall', red), actor, neighbour], mode, reversed, [-1, -2, -1]);
          output.push({ films, swapped, solid, crowd, instanced, id, aov, tied, msaa, thick, grouped, mode });
        }
      }
      return output;
    });
    for (const { films, swapped, solid, crowd, instanced, id, aov, tied, msaa, thick, grouped, mode } of results) {
      for (const frame of grouped) {
        assert.equal(frame.error, 0);
        assert.equal(frame.report.ranked, 1);
        assert.ok(frame.left[2] > frame.left[0] && frame.right[2] > frame.right[0], JSON.stringify(frame));
      }
      assert.equal(id, 40);
      assert.ok(aov[2] > aov[0], JSON.stringify(aov));
      assert.equal(msaa.error, 0);
      assert.equal(msaa.gaps, 0, JSON.stringify(msaa));
      assert.equal(thick.error, 0);
      assert.ok(thick.left[2] > thick.left[0], JSON.stringify(thick));
      assert.equal(thick.report.leftovers.some(note => note.part === 'transparent layer limit'), false);
      assert.equal(tied.error, 0);
      assert.ok(tied.left[2] > tied.left[0] && tied.left[0] > 0, JSON.stringify(tied));
      for (const frame of [films, swapped, solid, ...crowd, ...instanced]) assert.equal(frame.error, 0);
      assert.ok(films.left[2] > films.left[0] && films.right[0] > films.right[2], JSON.stringify(films));
      assert.deepEqual(films.left, swapped.left);
      assert.deepEqual(films.right, swapped.right);
      assert.ok(solid.left[2] > solid.left[0], JSON.stringify(solid));
      assert.deepEqual(solid.report.leftovers, []);
      assert.deepEqual(instanced.map(frame => frame.report.ranked), [1, 0, 1]);
      assert.deepEqual(instanced.map(frame => frame.left[2] > frame.left[0]), [true, false, true]);
      assert.deepEqual(crowd.map(frame => frame.report.ranked), [1, 0, 1]);
      assert.deepEqual(crowd.map(frame => frame.left[2] > frame.left[0]), [true, false, true]);
    }
  } finally {
    await browser.close();
    await server.close();
  }
});
