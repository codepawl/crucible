import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const gpuOptions = { skip: process.env.RENDER_TESTS !== '1', timeout: 180000 };
test('WebGPU and WebGL2 layer glass, light and alpha at the sample depth', gpuOptions, () => exerciseLayers(false));
test('Deep intersections, strip refraction and native palette transforms agree across modes', gpuOptions, () => exerciseLayers(true));

test('Deep glass rays reach the core and coincident priorities agree across backends', gpuOptions, () => exerciseLayers('boundaries'));

async function exerciseLayers(extended) {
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
    await page.addInitScript(() => {
      Element.prototype.requestPointerLock = async () => {};
    });
    page.on('console', message => {
      if (message.type() === 'error' || message.text().includes('INVALID_')) console.error(message.text());
    });
    await page.route('**/flush-mode.html', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/flush-mode.html`);
    const results = await page.evaluate(async extended => {
      const { CrucibleRenderer } = await import('/src/renderer.js');
      const { coplanarMode } = await import('/src/coplanar-overlap.js');
      const { WebGPUGlazeRenderer } = await import('/src/glaze-backend-webgpu.js');
      const { createGlazeRenderer } = await import('/src/glaze-webgpu-renderer.js');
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
      const { installCrowdShader } = await import('/src/shaders.js');
      installCrowdShader('uniform float crowdEnabled; mat4 crowdTransform(){ mat4 pose = jointMatrix(0); pose[3].z += time + float(gl_InstanceID); return pose; }');
      const { createSkinPose } = await import('/src/skinning.js');
      const { createMorphPose } = await import('/src/morph.js');
      const { setCrowdFlushSampler } = await import('/src/coplanar-overlap.js');
      const { box, sphere } = await import('/src/geometry.js');
      const results = [];
      const frame = { eye: [0, 0, 3], target: [0, 0, 0], time: 0, fov: 45 };
      let fullFrame;
      async function draw(native, mode, parts, samples = 4, smallBudget = false, fromEnvironment = false) {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 128;
        canvas.style.cssText = 'width:160px;height:128px';
        document.body.append(canvas);
        const options = { resolveCoplanar: coplanarMode(mode), ground: false, pixelRatio: 1, hdr: true, depth: true, samples };
        if (smallBudget === true) options.memoryBudgetMiB = 2;
        let renderer;
        if (fromEnvironment) {
          delete options.resolveCoplanar;
          renderer = await createGlazeRenderer(canvas, parts, {
            ...options, depth: !native, backend: native ? 'webgpu' : 'webgl2', environment: { resolveCoplanar: mode },
          });
        } else {
          renderer = native ? await WebGPUGlazeRenderer.create(canvas, parts, options) : new CrucibleRenderer(canvas, parts, options);
        }
        try {
          if (smallBudget === 'strip') {
            renderer.memoryBudgetFollowsScene = false;
            renderer.memoryBudgetMiB = ((renderer.memoryPlan?.estimatedBytes ?? 0) + 65536) / 1048576;
          }
          const device = renderer.device;
          device?.pushErrorScope('validation');
          const moving = parts.find(part => part.name === 'outside');
          if (moving) {
            moving.matrix[12] *= -1;
            renderer.updateParts(parts);
          }
          renderer.render(frame);
          if (moving) {
            const before = document.createElement('canvas').getContext('2d');
            before.drawImage(canvas, 0, 0);
            const pixel = before.getImageData(110, 64, 1, 1).data;
            if (pixel[0] > pixel[2] + 40) throw Error('Stale glass ray hit');
            moving.matrix[12] *= -1;
            renderer.updateParts(parts);
          }
          renderer.render(frame);
          if (smallBudget === 'strip' && !(renderer.depthReport.layers.rows < 128)) throw Error('Missing strips');
          if (smallBudget && renderer.depthReport.layers.block !== 1) throw Error('Expected single-depth fallback');
          if (parts.length === 1025 && renderer.depthReport.layers.ordered !== 1025) throw Error(JSON.stringify(renderer.depthReport.layers));
          if (parts.length === 257) {
            const layers = renderer.depthReport.layers;
            if (layers.limit !== 257 || (native && layers.block !== 8)) throw Error(JSON.stringify(layers));
          }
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
          if (parts.length === 2 && parts[0].name === 'film' && samples === 4 && parts[1].name === 'light') {
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
            if (!smallBudget) fullFrame = pixels;
            else if (!fullFrame || pixels.some((value, i) => Math.abs(value - fullFrame[i]) > 1)) throw Error('Strip seam or wrong coverage');
          }
          const read = x => Array.from(context.getImageData(x, 64, 1, 1).data).slice(0, 3);
          if (extended) {
            if (native && parts.some(part => part.crowd) && (!renderer.actorProgram || renderer.crowdFeedback)) throw Error('Missing native compute');
            const layers = renderer.depthReport.layers;
            if (smallBudget === 'strip' && !layers.rayExits) throw Error('No BVH exits');
            if (!native && parts.length === 128 && renderer.context.getExtension('EXT_float_blend') &&
                renderer.context.getExtension('EXT_color_buffer_float') && !layers.dual) throw Error('Missing dual peel');
            return { rgb: [read(50), read(110)], layers, pixels: context.getImageData(0, 0, 160, 128).data };
          }
          return [read(50), read(110)];
        } finally {
          renderer.dispose();
          canvas.remove();
        }
      }
      if (extended) {
        installCrowdShader({ velocity: [0, 0, 1], spacing: [0, 0, 1] });
        for (const native of [true, false]) {
          let reference;
          for (const mode of ['realtime', 'accurate']) {
            const ball = panel('ball', [0, 1, 1]);
            ball.geometry = sphere(36, 24);
            Object.assign(ball.material, { transmission: 1, roughness: 0.02, ior: 1.5, thickness: 2 });
            const backdrop = panel('backdrop', [1, 1, 1]);
            backdrop.material.emission = 1;
            backdrop.matrix[14] = -2;
            backdrop.matrix[0] = 5;
            backdrop.matrix[5] = 5;
            if (extended === 'boundaries') {
              const geometry = sphere(12, 8);
              const material = { ...ball.material, color: [1, 1, 1] };
              const tinted = { ...material, attenuationColor: [0.001, 1, 1], attenuationDistance: 0.1, dielectricPriority: 2 };
              const shells = Array.from({ length: 100 }, (_, i) => {
                const matrix = identity();
                matrix[0] = matrix[5] = matrix[10] = 0.75 - i * 0.006;
                return { ...ball, name: 'lens' + i, geometry, matrix, material: i === 99 ? tinted : material };
              });
              const deep = await draw(native, mode, [backdrop, ...shells]);
              const middle = (64 * 160 + 80) * 4;
              function check(layer, reason) {
                const rgb = layer.pixels.slice(middle, middle + 3);
                if (rgb[1] - rgb[0] < 55 || rgb[1] < 100) throw Error([reason, native, mode, rgb, JSON.stringify(layer.layers)].join(' '));
              }
              check(deep, 'Lost core');
              const clear = shells[0];
              const winner = { ...clear, name: 'priority', material: tinted };
              const first = await draw(native, mode, [backdrop, clear, winner]);
              const second = await draw(native, mode, [backdrop, winner, clear]);
              check(first, 'Coincident');
              check(second, 'Reversed');
              for (let i = middle; i < middle + 3; i++) {
                if (Math.abs(first.pixels[i] - second.pixels[i]) > 2) throw Error('Unstable priority');
              }
              const pane = panel('thin', [1, 1, 1]);
              for (const glassBoundary of ['thin', 'solidify']) {
                pane.material = { ...tinted, glassBoundary, thickness: 0.3 };
                const result = await draw(native, mode, [backdrop, pane]);
                check(result, glassBoundary);
                const key = glassBoundary === 'thin' ? 'thin' : 'solidified';
                if (result.layers.volumeInfo?.[key] !== 1) throw Error('Missing ' + glassBoundary);
              }
              // Two overlapping shells of one mesh enclose one continuous
              // medium. A parity test would turn the overlap into a cavity.
              const cube = box(0);
              const offset = 0.25;
              const positions = new Float32Array([...cube.positions, ...cube.positions]);
              for (let i = 0; i < cube.positions.length; i++) positions[i] += offset;
              const indices = new Uint32Array([...cube.indices, ...Array.from(cube.indices, i => i + cube.positions.length / 3)]);
              const normals = new Float32Array([...cube.normals, ...cube.normals]);
              const medium = { ...tinted, attenuationColor: [0.15, 1, 1], attenuationDistance: 1 };
              const merged = { ...clear, material: medium, geometry: cube, matrix: identity() };
              const depth = Math.max(...cube.positions) - Math.min(...cube.positions);
              merged.matrix[10] = (depth + offset) / depth;
              merged.matrix[14] = offset / 2;
              const union = await draw(native, mode, [backdrop, merged]);
              const crossed = await draw(native, mode, [backdrop, { ...merged, geometry: { positions, indices, normals }, matrix: identity() }]);
              check(crossed, 'Winding');
              // Include the shared triangle diagonal where fused products
              // can otherwise reject both triangles on one backend.
              for (let i = middle; i < middle + 32; i += 4) {
                if (Math.abs(union.pixels[i] - crossed.pixels[i]) > 3) {
                  throw Error('Incorrect optical distance through overlap ' + [native, mode, i, union.pixels[i], crossed.pixels[i]]);
                }
              }
              const hole = { ...cube, indices: cube.indices.slice(6) };
              const repaired = await draw(native, mode, [backdrop, { ...merged, geometry: hole }]);
              if (repaired.layers.volumeInfo?.repaired !== 1 || Math.abs(repaired.pixels[middle] - union.pixels[middle]) > 3) {
                throw Error('Repair changed the optical distance');
              }
              results.push(deep.layers);
              continue;
            }
            const lens = await draw(native, mode, [backdrop, ball]);
            if (!lens.layers.rayExits || lens.layers.ordered !== 1) throw Error('Expected direct glass sphere');
            // A dropped MSAA sample lets white background through a cyan filter.
            for (let y = 38; y < 90; y++) {
              for (let x = 54; x < 106; x++) {
                const pixel = (160 * y + x) * 4;
                if (lens.pixels[pixel + 1] - lens.pixels[pixel] < 55) throw Error('Glass seam at ' + x + ',' + y);
              }
            }
            const shell = { ...ball, name: 'shell', matrix: identity(), material: { ...ball.material, color: [1, 1, 1] } };
            shell.matrix[0] = 1.1;
            shell.matrix[4] = 0.1;
            shell.matrix[10] = 0.8;
            const core = { ...shell, name: 'core', matrix: identity(), material: { ...shell.material, ior: 1.33,
              attenuationColor: [0.02, 1, 1], attenuationDistance: 0.5 } };
            core.matrix[0] = core.matrix[5] = core.matrix[10] = 0.48;
            const nested = await draw(native, mode, [backdrop, shell, core]);
            const reversed = await draw(native, mode, [backdrop, core, shell]);
            const expected = mode === 'accurate' ? 64 : 24;
            if (nested.layers.volumeSteps !== expected || reversed.layers.volumeSteps !== expected) throw Error('Missing medium traversal');
            const middle = (64 * 160 + 80) * 4;
            for (let y = 54; y < 74; y++) {
              for (let x = 70; x < 90; x++) {
                const pixel = (160 * y + x) * 4;
                if (nested.pixels[pixel + 1] - nested.pixels[pixel] < 55) throw Error('Missing core absorption');
                for (let channel = pixel; channel < pixel + 3; channel++) {
                  if (Math.abs(nested.pixels[channel] - reversed.pixels[channel]) > 2) throw Error('Submission order changed the medium');
                }
              }
            }
            core.matrix[10] = 0.04;
            const thin = await draw(native, mode, [backdrop, shell, core]);
            if (thin.pixels[middle] < nested.pixels[middle] + 40) throw Error('Absorption ignored the distance inside the core');
            const custom = { ...shell, geometry: { ...sphere(12, 8) }, morph: createMorphPose(1) };
            const deltas = new Float32Array(custom.geometry.positions.length);
            for (let i = 0; i < deltas.length; i += 3) deltas[i] = 0.25 * custom.geometry.positions[i + 1];
            custom.geometry.morphTargets = [{ positions: deltas }];
            custom.morph.weights[0] = 1;
            const posed = await draw(native, mode, [backdrop, custom]);
            if (posed.layers.volumeSteps !== expected || posed.pixels[middle] < 100) throw Error('Missing posed mesh exit');
            // A joint moves the whole lens to the right. White samples in
            // the tinted interior reveal a false exit on a triangle edge.
            custom.skin = createSkinPose(1);
            custom.skin.jointMatrices[12] = 0.85;
            const vertexCount = deltas.length / 3;
            custom.geometry.skinIndices = new Uint16Array(vertexCount * 4);
            custom.geometry.skinWeights = new Float32Array(vertexCount * 4);
            for (let i = 0; i < vertexCount; i++) custom.geometry.skinWeights[i * 4] = 1;
            custom.matrix = identity();
            custom.matrix[0] = custom.matrix[5] = custom.matrix[10] = 0.68;
            custom.material = { ...custom.material, attenuationColor: [0.001, 1, 1], attenuationDistance: 0.25 };
            const deformed = await draw(native, mode, [backdrop, custom]);
            if (deformed.layers.volumeSteps !== expected) throw Error('Missing skinned glass');
            for (let y = 54; y < 74; y++) {
              for (let x = 104; x < 118; x++) {
                const pixel = (160 * y + x) * 4;
                if (deformed.pixels[pixel + 1] - deformed.pixels[pixel] < 55) throw Error('Skinned glass seam at ' + x + ',' + y);
              }
            }
            if (deformed.rgb[0][0] < 155) throw Error('Glass still covers the rest pose');
            const first = panel('first', red);
            const second = panel('second', blue);
            second.geometry = first.geometry;
            const data = identity();
            data[14] = -0.5;
            first.crowd = second.crowd = { data };
            const actors = await draw(native, mode, [panel('wall', red), first, second]);
            const sheets = Array.from({ length: 128 }, (_, i) => panel('film' + i, i % 2 ? red : blue, (i - 63.5) * 0.008, 0.24));
            const crossed = await draw(native, mode, sheets);
            if (reference && crossed.rgb.flat().some((v, i) => Math.abs(v - reference[i]) > 1)) throw Error('Truncated layers');
            reference = crossed.rgb.flat();
            const rear = panel('rear', red);
            rear.matrix[14] = -1;
            const glass = panel('shell', [1, 1, 1]);
            if (mode === 'accurate') {
              glass.geometry = box(0);
              glass.matrix[0] = glass.matrix[5] = 1.8;
              glass.matrix[10] = 0.16;
            }
            Object.assign(glass.material, { transmission: 1, roughness: 0.02, ior: 1.45, thickness: 0.16 });
            const film = panel('front', blue, 0, 0.4);
            film.matrix[14] = 0.25;
            const parts = [rear, glass, film];
            const full = await draw(native, mode, parts);
            const strips = await draw(native, mode, parts, 4, 'strip');
            let peak = 0;
            for (let i = 0; i < full.pixels.length; i++) peak = Math.max(peak, Math.abs(full.pixels[i] - strips.pixels[i]));
            const prism = panel('prism', [1, 1, 1]);
            prism.geometry.normals = new Float32Array(Array(4).fill([-0.94, 0, 0.341]).flat());
            Object.assign(prism.material, { transmission: 1, roughness: 0.025, thickness: 6.5, ior: 2.4 });
            const wall = panel('red', red);
            wall.matrix[0] = 4;
            wall.matrix[5] = 3;
            wall.matrix[12] = 9.3;
            wall.matrix[14] = -7;
            wall.material.emission = 2;
            const filter = panel('filter', [0.01, 1, 1]);
            const inner = panel('inner', [1, 1, 1]);
            for (const shell of [filter, inner]) {
              shell.geometry = box(0);
              shell.matrix.set(wall.matrix);
              shell.matrix[0] = 7;
              shell.matrix[5] = 5;
              shell.matrix[10] = shell === inner ? 0.12 : 0.32;
              shell.matrix[14] += 0.6;
              Object.assign(shell.material, { transmission: 1, thickness: shell.matrix[10], ior: shell === inner ? 1.1 : 1.4 });
            }
            const clear = await draw(native, mode, [prism, wall]);
            if (clear.rgb[1][0] < 180) throw Error('Missing off-screen control');
            const filtered = await draw(native, mode, [prism, filter, inner, wall]);
            results.push({ native, mode, actors: actors.rgb, layers: crossed.layers, peak, filtered: filtered.rgb });
          }
        }
        return results;
      }
      for (const native of [true, false]) {
        for (const mode of ['realtime', 'accurate']) {
          const white = [1, 1, 1];
          const wall = panel('white', white);
          wall.matrix[14] = -0.1;
          const pane = panel('mapped', white);
          pane.material.transmission = 1;
          pane.material.roughness = 0.03;
          const image = document.createElement('canvas');
          image.width = image.height = 2;
          const paint = image.getContext('2d');
          paint.fillStyle = '#00ff00';
          paint.fillRect(0, 0, 2, 2);
          pane.material.map = { image };
          pane.geometry.uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
          pane.morph = createMorphPose(1);
          pane.geometry.morphTargets = [{ positions: new Float32Array(12).fill(0.01) }];
          pane.morph.weights[0] = 1;
          pane.material.thickness = 0.03;
          const mapped = await draw(native, mode, [wall, pane]);
          const secondUvPane = panel('second-uv-glass', white);
          const split = document.createElement('canvas');
          split.width = 2;
          split.height = 1;
          const swatches = split.getContext('2d');
          swatches.fillStyle = '#ff0000';
          swatches.fillRect(0, 0, 1, 1);
          swatches.fillStyle = '#00ff00';
          swatches.fillRect(1, 0, 1, 1);
          secondUvPane.material = { ...pane.material, map: { image: split, uvChannel: 1 } };
          secondUvPane.geometry.uvs = new Float32Array([0.25, 0.5, 0.25, 0.5, 0.25, 0.5, 0.25, 0.5]);
          secondUvPane.geometry.lightUvs = new Float32Array([0.75, 0.5, 0.75, 0.5, 0.75, 0.5, 0.75, 0.5]);
          const secondUv = await draw(native, mode, [wall, secondUvPane], 4, false, true);
          if (secondUv[0][1] <= secondUv[0][0] + 30) throw Error('Glass must sample UV1 on ' + mode + ': ' + JSON.stringify(secondUv));
          // The right ray exits the pane beyond the viewport. Even the nearest
          // edge of the backdrop lies outside the camera frustum (x > 5.18).
          const prism = panel('prism', white);
          prism.geometry.normals = new Float32Array(Array(4).fill([-0.94, 0, 0.341]).flat());
          Object.assign(prism.material, { transmission: 1, roughness: 0.025, thickness: 6.5, ior: 2.4 });
          const backdrop = panel('outside', red);
          backdrop.matrix[0] = 4;
          backdrop.matrix[5] = 3;
          backdrop.matrix[12] = 9.3;
          backdrop.matrix[14] = -7;
          backdrop.material.emission = 2;
          backdrop.material.emissiveColor = red;
          const outside = await draw(native, mode, [prism, backdrop]);
          pane.clipPlanes = [{ normal: [1, 0, 0], constant: 0 }];
          const clipped = await draw(native, mode, [wall, pane]);
          if (clipped[0][0] <= clipped[1][0] + 40) throw Error('Clip ignored ' + JSON.stringify(clipped));
          const texturedWall = panel('textured', white);
          texturedWall.geometry.uvs = pane.geometry.uvs;
          texturedWall.matrix.set(backdrop.matrix);
          texturedWall.material.map = { image };
          const textureHit = await draw(native, mode, [prism, texturedWall]);
          if (textureHit[1][1] < textureHit[1][0] + 20) throw Error('Missing reflected map ' + JSON.stringify(textureHit));
          const blocker = panel('blocker', white);
          blocker.castShadow = true;
          blocker.matrix[0] = 3;
          blocker.matrix[5] = 1.3;
          blocker.matrix[12] = 5;
          blocker.matrix[13] = 3;
          blocker.matrix[14] = -5;
          const shadowHit = await draw(native, mode, [prism, texturedWall, blocker]);
          if (shadowHit[1][1] > textureHit[1][1] - 20) throw Error('Missing shadow ' + JSON.stringify({ shadowHit, textureHit }));
          blocker.clipPlanes = [{ normal: [0, -1, 0], constant: 0 }];
          const removedShadow = await draw(native, mode, [prism, texturedWall, blocker]);
          if (Math.abs(removedShadow[1][1] - textureHit[1][1]) > 2) throw Error('Clipped object still casts a shadow');
          const mirror = panel('mirror', white);
          mirror.matrix.set(backdrop.matrix);
          mirror.material.metallic = 1;
          mirror.material.roughness = 0;
          const lightCard = panel('return', blue);
          lightCard.matrix.set(backdrop.matrix);
          lightCard.matrix[14] = -1;
          lightCard.material.emission = 2;
          const bounced = await draw(native, mode, [prism, mirror, lightCard]);
          if (bounced[1][2] < bounced[1][0] + 50) throw Error('Missing second ray ' + JSON.stringify(bounced));
          const actor = panel('avatar', blue, 0, 0.92);
          actor.geometry.skinIndices = new Uint16Array(16);
          actor.geometry.skinWeights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
          actor.geometry.morphTargets = [{ positions: new Float32Array([0, 0, 0.6, 0, 0, 0.6, 0, 0, 0.6, 0, 0, 0.6]) }];
          actor.morph = createMorphPose(1);
          actor.skin = createSkinPose(1);
          actor.skin.jointMatrices[14] = 0.5;
          actor.matrix[14] = -0.8;
          actor.morph.weights[0] = 1;
          const posed = await draw(native, mode, [wall, actor]);
          if (native) {
            const crowd = panel('actor', blue);
            crowd.crowd = {};
            setCrowdFlushSampler(crowd.crowd, part => part.geometry.positions.map((value, i) => i % 3 === 2 ? -1 : value));
            const hidden = await draw(native, mode, [crowd, wall]);
            if (hidden[0][0] < 120) throw Error('Crowd stayed in front ' + JSON.stringify(hidden));
          }
          const first = panel('first', red);
          const second = panel('second', blue);
          second.geometry = first.geometry;
          const palette = identity();
          palette[14] = -0.5;
          first.crowd = second.crowd = { data: palette };
          const actors = await draw(native, mode, [wall, first, second]);
          if (actors[0][2] < actors[0][0] + 40) throw Error('Custom crowd lost its instance slot ' + JSON.stringify(actors));
          const film = panel('film', blue, -0.35, 0.7);
          const light = panel('light', red, 0.35, 0.65);
          light.material.alphaMode = 'add';
          const glass = panel('glass', [0.06, 0.8, 0.8], 0);
          Object.assign(glass.material, { transmission: 1, roughness: 0.02, ior: 1.5 });
          const crossed = await draw(native, mode, [film, light]);
          const strips = await draw(native, mode, [film, light], 4, 'strip');
          if (JSON.stringify(strips) !== JSON.stringify(crossed)) throw Error('Strip mismatch ' + JSON.stringify({ strips, crossed }));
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
          if (native) {
            const fallback = await draw(native, mode, layers, 4, true);
            if (JSON.stringify(fallback) !== JSON.stringify(foreground)) throw Error('Depth block changed the result');
          }
          const stack = Array.from({ length: 40 }, (_, i) => panel('face' + i, i === 39 ? blue : red));
          for (const face of stack) face.geometry = stack[0].geometry;
          const solid = await draw(native, mode, stack);
          {
            const triangle = panel('single', white).geometry;
            triangle.positions = new Float32Array([-2, -2, 0, 2, -2, 0, 0, 2, 0]);
            triangle.normals = triangle.normals.slice(0, 9);
            triangle.indices = new Uint32Array([0, 1, 2]);
            const deep = Array.from({ length: 257 }, (_, i) => {
              const sheet = panel('sheet' + i, i === 256 ? blue : red, 0, 0.85);
              sheet.geometry = triangle;
              sheet.matrix[14] = i * 0.004;
              return sheet;
            });
            const front = await draw(native, mode, deep, 1);
            const stack = Array.from({ length: 1025 }, (_, i) => {
              const sheet = panel('stack' + i, i === 1024 ? blue : red, 0, 0.85);
              sheet.geometry = triangle;
              sheet.matrix[14] = i * 0.001;
              return sheet;
            });
            const ordered = await draw(native, mode, stack.reverse(), 1);
            if (ordered[0][2] < ordered[0][0] + 25) throw Error('Wrong foreground in sorted stack ' + JSON.stringify(ordered));
            if (front[0][2] < front[0][0] + 25) throw Error('Missing layer 257 ' + JSON.stringify(front));
          }
          results.push({ native, mode, outside, mapped, posed, crossed, mixed, swapped, single, solid, volume, bypass, foreground });
        }
      }
      return results;
    }, extended);
    if (extended === 'boundaries') {
      assert.equal(results.length, 4);
      for (const layers of results) {
        assert.equal(layers.volumeInfo.bodies, 100);
        assert.ok(layers.volumePasses > 1, JSON.stringify(layers));
      }
      return;
    }
    if (extended) {
      assert.equal(results.length, 4);
      for (const { native, actors, layers, peak, filtered } of results) {
        assert.ok(actors[0][2] > actors[0][0] + 40, JSON.stringify(actors));
        assert.ok(peak <= 1, 'Strip refraction changed by ' + peak);
        assert.equal(layers.limit, layers.bound);
        if (native) assert.ok(layers.block >= 8);
        assert.ok(filtered[1][0] < 120, JSON.stringify(filtered));
      }
      return;
    }
    for (const { outside, mapped, posed, crossed, mixed, swapped, single, solid, volume, bypass, foreground } of results) {
      assert.ok(outside[1][0] > outside[1][2] + 40, JSON.stringify(outside));
      assert.ok(mapped[0][1] > mapped[0][0] + 30, JSON.stringify(mapped));
      assert.ok(posed[0][2] > posed[0][0] + 30, JSON.stringify(posed));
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
      for (const scene of ['outside', 'mapped', 'posed', 'crossed', 'mixed', 'single', 'solid', 'volume', 'bypass', 'foreground']) {
        const expected = reference[scene].flat();
        native[scene].flat().forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= 5, scene + ' ' + value + ' vs ' + expected[i]));
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
}
