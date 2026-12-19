import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('WebGPU and WebGL2 layer glass, light and alpha at the sample depth', { skip: process.env.RENDER_TESTS !== '1', timeout: 180000 }, async () => {
  const { chromium } = await import('playwright');
  const { createServer } = await import('vite');
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
  await server.listen();
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl'],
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
      const { WebGPUGlazeRenderer } = await import('/src/glaze-backend-webgpu.js');
      await import('/src/liquid-shader.js');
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
      const { box } = await import('/src/geometry.js');
      const results = [];
      const frame = { eye: [0, 0, 3], target: [0, 0, 0], time: 0, fov: 45 };
      async function draw(native, mode, parts, samples = 4) {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 128;
        canvas.style.cssText = 'width:160px;height:128px';
        document.body.append(canvas);
        const options = { resolveCoplanar: coplanarMode(mode), ground: false, pixelRatio: 1, hdr: true, depth: true, samples };
        const renderer = native ? await WebGPUGlazeRenderer.create(canvas, parts, options) : new CrucibleRenderer(canvas, parts, options);
        try {
          const device = renderer.device;
          device?.pushErrorScope('validation');
          renderer.render(frame);
          renderer.render(frame);
          const copy = document.createElement('canvas');
          copy.width = canvas.width;
          copy.height = canvas.height;
          const context = copy.getContext('2d');
          context.drawImage(canvas, 0, 0);
          const error = native ? await device.popErrorScope() : renderer.context.getError();
          if (error) throw Error(error.message ?? 'GL error ' + error);
          if (parts.length === 40 && native) {
            const ids = await renderer.readObjectIds(frame);
            if (ids[(64 * 160 + 80) * 4] !== 40) throw Error('Wrong front ID ' + ids[(64 * 160 + 80) * 4]);
          }
          const read = x => Array.from(context.getImageData(x, 64, 1, 1).data).slice(0, 3);
          return [read(50), read(110)];
        } finally {
          renderer.dispose();
          canvas.remove();
        }
      }
      for (const native of [true, false]) {
        for (const mode of ['realtime', 'accurate']) {
          const film = panel('film', blue, -0.35, 0.7);
          const light = panel('light', red, 0.35, 0.65);
          light.material.alphaMode = 'add';
          const glass = panel('glass', [0.06, 0.8, 0.8], 0);
          Object.assign(glass.material, { transmission: 1, roughness: 0.02, ior: 1.5 });
          const crossed = await draw(native, mode, [film, light]);
          const mixed = await draw(native, mode, [glass, light, film]);
          const swapped = await draw(native, mode, [film, light, glass]);
          const bright = { ...light, material: { ...light.material, throughGlass: true } };
          const bypass = await draw(native, mode, [glass, bright, film]);
          const single = await draw(native, mode, [film, light], 1);
          const body = panel('body', [0.22, 0.83, 0.72]);
          body.geometry = box(0);
          body.matrix[0] = body.matrix[5] = 1.8;
          body.matrix[10] = 0.15;
          Object.assign(body.material, { transmission: 1, roughness: 0.32, thickness: 0.16, ior: 1.5 });
          const volume = await draw(native, mode, [body, light, film]);
          const layers = Array.from({ length: 20 }, (_, index) => {
            const layer = panel('layer' + index, index === 19 ? blue : red, 0, 0.8);
            layer.geometry = film.geometry;
            layer.matrix[14] = index * 0.01;
            return layer;
          });
          const foreground = await draw(native, mode, layers.reverse());
          const stack = Array.from({ length: 40 }, (_, i) => panel('face' + i, i === 39 ? blue : red));
          for (const face of stack) face.geometry = stack[0].geometry;
          const solid = await draw(native, mode, stack);
          results.push({ native, mode, crossed, mixed, swapped, single, solid, volume, bypass, foreground });
        }
      }
      return results;
    });
    for (const { crossed, mixed, swapped, single, solid, volume, bypass, foreground } of results) {
      assert.ok(bypass[0][0] > mixed[0][0] + 20, JSON.stringify(bypass));
      assert.ok(foreground[0][2] > foreground[0][0], JSON.stringify(foreground));
      assert.ok(volume[0][0] < crossed[0][0] && volume[1][0] > volume[0][0], JSON.stringify(volume));
      for (const pair of [crossed, single, mixed]) assert.ok(pair[1][0] > pair[0][0] + 15, JSON.stringify(pair));
      assert.ok(mixed[0][0] < crossed[0][0], JSON.stringify(mixed));
      assert.deepEqual(swapped, mixed);
      assert.ok(solid[0][2] > solid[0][0]);
    }
    for (const native of results.filter(entry => entry.native)) {
      const reference = results.find(entry => !entry.native && entry.mode === native.mode);
      for (const scene of ['crossed', 'mixed', 'single', 'solid', 'volume', 'bypass', 'foreground']) {
        const expected = reference[scene].flat();
        native[scene].flat().forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= 5, scene + ' ' + value + ' vs ' + expected[i]));
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
});
