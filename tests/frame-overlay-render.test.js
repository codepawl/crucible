import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { decodePngPixels } from './support/png-pixels.mjs';

// The frame overlay through the MCP server (#4379): a catalog PNG cuts a hole in a red sheet and a green line of type sits under
// it, in scene_look and in a render job, with the fonts and the image sent by the host and no page outside Crucible.

const WIDTH = 320;
const HEIGHT = 180;

async function call(client, name, argumentsValue) {
  const result = await client.callTool({ name, arguments: argumentsValue }, { timeout: 300000 });
  assert.equal(result.isError, undefined, result.content?.find(item => item.type === 'text')?.text);
  return result;
}

function pixelAt(image, column, row) {
  const offset = (row * image.width + column) * image.channels;
  return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
}

function countGreen(image, top, bottom) {
  let count = 0;
  for (let row = top; row < bottom; row++) {
    for (let column = 0; column < image.width; column++) {
      const [red, green, blue] = pixelAt(image, column, row);
      if (green > 150 && red < 100 && blue < 100) count++;
    }
  }
  return count;
}

function assertOverlay(image) {
  // Outside the picture the sheet is the mask colour; inside its opaque square the grey scene shows through.
  const [cornerRed, cornerGreen, cornerBlue] = pixelAt(image, 4, 4);
  assert.ok(cornerRed > 240 && cornerGreen < 15 && cornerBlue < 15, `corner is the red sheet, got ${[cornerRed, cornerGreen, cornerBlue]}`);
  const [centreRed, centreGreen, centreBlue] = pixelAt(image, Math.round(image.width / 2), Math.round(image.height / 2));
  assert.ok(Math.abs(centreRed - centreGreen) < 12 && Math.abs(centreGreen - centreBlue) < 12, `centre shows the grey scene, got ${[centreRed, centreGreen, centreBlue]}`);
  assert.ok(countGreen(image, Math.round(image.height * 0.8), image.height) > 40, 'the green line of type is drawn near the bottom');
}

test('a frame overlay draws its mask and type in scene_look and in a render job', async context => {
  const folder = await mkdtemp(join(tmpdir(), 'crucible-frame-overlay-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  // A 64 pixel picture: an opaque square in the middle half, transparent around it.
  const square = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).png().toBuffer();
  const mask = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: square, top: 16, left: 16 }]).png().toBuffer();
  await writeFile(join(folder, 'mask.png'), mask);
  const { Client } = await import('@modelcontextprotocol/client');
  const { InMemoryTransport } = await import('@modelcontextprotocol/server');
  const { createAgentRuntime } = await import('../scripts/agent-runtime.mjs');
  const { createAgentMcpServer } = await import('../scripts/mcp-server.mjs');
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 256, assets: folder, jobs: join(folder, 'jobs') });
  const mcp = createAgentMcpServer(runtime);
  const client = new Client({ name: 'frame-overlay-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const catalog = (await call(client, 'scene_asset_catalog', {})).structuredContent;
    const image = catalog.assets.find(asset => asset.name === 'mask.png').assetId;
    const recipe = {
      format: 'crucible.scene', schemaVersion: 1,
      geometries: [{ id: 'box', type: 'box' }],
      materials: [{ id: 'grey', color: [0.5, 0.5, 0.5], roughness: 1 }],
      nodes: [{ id: 'far', geometry: 'box', material: 'grey', translation: [0, 0, -50], scale: [0.01, 0.01, 0.01] }],
      camera: { eye: [0, 0, 5], target: [0, 0, 0], fov: 40 },
      environment: {
        world: false, ground: false, skyTop: [0.3, 0.3, 0.3], skyBottom: [0.3, 0.3, 0.3],
        frameOverlay: {
          image: { image, mode: 'mask', size: 0.9, color: '#ff0000' },
          text: [{ text: 'IIIIIIII', font: 'jetbrains-mono', weight: 'bold', size: 0.12, tracking: 0.3, position: [0.5, 0.92], color: '#00ff00' }],
        },
      },
    };
    const created = (await call(client, 'scene_create', { recipe })).structuredContent;
    const inspected = (await call(client, 'scene_inspect', { sessionId: created.sessionId })).structuredContent;
    assert.equal(JSON.stringify(inspected).includes('"frameOverlay"'), true);
    const look = await call(client, 'scene_look', { sessionId: created.sessionId });
    assertOverlay(decodePngPixels(Buffer.from(look.content.find(item => item.type === 'image').data, 'base64')));
    const submitted = (await call(client, 'scene_render_submit', { sessionId: created.sessionId, expectedRevision: created.revision ?? 0, settings: { kind: 'image', width: WIDTH, height: HEIGHT } })).structuredContent;
    for (let attempt = 0; attempt < 3000; attempt++) {
      const record = (await call(client, 'scene_render_status', { jobId: submitted.jobId })).structuredContent;
      if (record.state === 'completed') break;
      assert.ok(!['cancelled', 'failed'].includes(record.state), JSON.stringify(record));
      await delay(100);
    }
    const result = (await call(client, 'scene_render_result', { jobId: submitted.jobId })).structuredContent;
    assertOverlay(decodePngPixels(await readFile(result.artifacts[0].path)));
    await call(client, 'scene_render_release', { jobId: submitted.jobId });
  } finally {
    await client.close();
    await mcp.close();
    await runtime.close();
  }
});

// Five 2048 square pictures decode to 80 MiB, past the 64 MiB frame pool, so swapping the overlay image through all of them only
// works when the pool drops the pictures the scene no longer names (#4386 review).
test('swapping the overlay image through more pictures than the pool holds keeps loading each one', { timeout: 600000 }, async context => {
  const folder = await mkdtemp(join(tmpdir(), 'crucible-frame-overlay-swap-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  for (let index = 0; index < 5; index++) {
    const picture = await sharp({ create: { width: 2048, height: 2048, channels: 4, background: { r: 40 * index, g: 40, b: 90, alpha: 1 } } }).png().toBuffer();
    await writeFile(join(folder, `large-${index}.png`), picture);
  }
  const { Client } = await import('@modelcontextprotocol/client');
  const { InMemoryTransport } = await import('@modelcontextprotocol/server');
  const { createAgentRuntime } = await import('../scripts/agent-runtime.mjs');
  const { createAgentMcpServer } = await import('../scripts/mcp-server.mjs');
  const runtime = createAgentRuntime({ backend: 'cpu', memory: 256, assets: folder, jobs: join(folder, 'jobs') });
  const mcp = createAgentMcpServer(runtime);
  const client = new Client({ name: 'frame-overlay-swap-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const assets = (await call(client, 'scene_asset_catalog', {})).structuredContent.assets;
    const idOf = name => assets.find(asset => asset.name === name).assetId;
    const recipe = {
      format: 'crucible.scene', schemaVersion: 1,
      geometries: [{ id: 'box', type: 'box' }],
      materials: [{ id: 'grey', color: [0.5, 0.5, 0.5], roughness: 1 }],
      nodes: [{ id: 'box', geometry: 'box', material: 'grey' }],
      camera: { eye: [0, 0, 5], target: [0, 0, 0], fov: 40 },
    };
    const created = (await call(client, 'scene_create', { recipe })).structuredContent;
    let revision = created.revision;
    for (let round = 0; round < 2; round++) {
      for (let index = 0; index < 5; index++) {
        const frameOverlay = { image: { image: idOf(`large-${index}.png`), mode: 'overlay', size: 0.3, opacity: 0.8 } };
        const applied = (await call(client, 'scene_apply', { sessionId: created.sessionId, expectedRevision: revision, operations: [{ type: 'set-environment', environment: { frameOverlay } }] })).structuredContent;
        assert.equal(applied.committed, true, JSON.stringify(applied));
        assert.equal(applied.renderError, undefined, `picture ${index}, round ${round}: ${applied.renderError}`);
        revision = applied.revision;
      }
    }
    const look = await call(client, 'scene_look', { sessionId: created.sessionId });
    assert.ok(look.content.some(item => item.type === 'image'));
  } finally {
    await client.close();
    await mcp.close();
    await runtime.close();
  }
});
