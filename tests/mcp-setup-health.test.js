import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene.js';
import { assessMcpSetupHealth, degradingSetupWarnings, setupHealthNoticeText } from '../src/mcp-setup-health.js';

const EIGHT_GIB = 8 * 1024 * 1024 * 1024;

test('assessMcpSetupHealth reports degraded only for warn items and keeps info-only setups ok', () => {
  const healthy = assessMcpSetupHealth({
    backend: 'gpu',
    memory: 512,
    totalMemoryBytes: EIGHT_GIB,
    assetsConfigured: true,
    jobsConfigured: true,
    nativeCookAvailable: true,
  });
  assert.equal(healthy.status, 'ok');
  assert.deepEqual(healthy.warnings, []);
  assert.equal(setupHealthNoticeText(healthy), '');

  const infoOnly = assessMcpSetupHealth({
    backend: 'gpu',
    memory: 256,
    totalMemoryBytes: EIGHT_GIB,
    assetsConfigured: false,
    jobsConfigured: false,
    nativeCookAvailable: false,
  });
  assert.equal(infoOnly.status, 'ok');
  assert.equal(infoOnly.warnings.length, 3);
  assert.deepEqual(degradingSetupWarnings(infoOnly), []);
  assert.equal(setupHealthNoticeText(infoOnly), '');

  const degraded = assessMcpSetupHealth({
    backend: 'cpu',
    memory: 192,
    totalMemoryBytes: EIGHT_GIB,
    assetsConfigured: false,
    jobsConfigured: false,
    skillSyncMismatch: '0.22.0',
  });
  assert.equal(degraded.status, 'degraded');
  const codes = degraded.warnings.map(warning => warning.code);
  assert.deepEqual(codes, ['CPU_BACKEND', 'LOW_MEMORY', 'ASSETS_UNCONFIGURED', 'JOBS_UNCONFIGURED', 'SKILLS_OUT_OF_SYNC']);
  for (const warning of degraded.warnings) {
    assert.equal(typeof warning.impact, 'string');
    assert.equal(typeof warning.fix, 'string');
    assert.ok(warning.impact.length > 0 && warning.fix.length > 0);
  }
  assert.match(setupHealthNoticeText(degraded), /Setup health is degraded \(CPU_BACKEND, LOW_MEMORY, SKILLS_OUT_OF_SYNC\)/);
});

test('info-only setup omits setupWarnings from instructions and first tool call while topic setupHealth returns full list', async () => {
  const health = assessMcpSetupHealth({
    backend: 'gpu',
    memory: 256,
    totalMemoryBytes: EIGHT_GIB,
    assetsConfigured: false,
    jobsConfigured: false,
    nativeCookAvailable: false,
  });
  const server = createAgentMcpServer(
    {
      activeSessionId: () => null,
      async close() {},
      setupHealth() { return health; },
      async capabilities() {
        return { scene: AGENT_SCENE_CAPABILITIES, phase: 'idle', availableIn: '0.22.0', setupHealth: health };
      },
    },
    { setupHealth: () => health },
  );
  const client = new Client({ name: 'test-client', version: '1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    assert.doesNotMatch(client.getInstructions(), /Setup health is degraded/);
    const first = (await client.callTool({ name: 'scene_capabilities', arguments: {} })).structuredContent;
    assert.equal('setupWarnings' in first, false);

    const topicAnswer = (await client.callTool({ name: 'scene_capabilities', arguments: { topic: 'setupHealth' } })).structuredContent;
    assert.equal(topicAnswer.topic, 'setupHealth');
    assert.equal(topicAnswer.value.status, 'ok');
    assert.equal(topicAnswer.value.warnings.length, 3);
  } finally {
    await client.close();
    await server.close();
  }
});

test('first non-capabilities tool emits one-shot warn setupWarnings and late SOFTWARE_WEBGL_FALLBACK surfaces on scene_look', async () => {
  let currentHealth = assessMcpSetupHealth({
    backend: 'gpu',
    memory: 192,
    totalMemoryBytes: EIGHT_GIB,
    assetsConfigured: false,
    jobsConfigured: false,
  });
  const events = [];
  const server = createAgentMcpServer(
    {
      activeSessionId: () => 'session-1',
      async close() {},
      setupHealth() { return currentHealth; },
      async capabilities() {
        return { scene: AGENT_SCENE_CAPABILITIES, phase: 'idle', availableIn: '0.22.0', setupHealth: currentHealth };
      },
      async create() {
        return { sessionId: 'session-1', revision: 1 };
      },
      async look() {
        currentHealth = assessMcpSetupHealth({
          backend: 'gpu',
          memory: 192,
          totalMemoryBytes: EIGHT_GIB,
          softwareWebGl: true,
        });
        return {
          data: 'AA==',
          mimeType: 'image/png',
          metadata: { sessionId: 'session-1', revision: 1, graphics: 'SwiftShader' },
        };
      },
    },
    {
      setupHealth: () => currentHealth,
      onLifecycleEvent: event => events.push(event),
    },
  );
  const client = new Client({ name: 'test-client', version: '1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    assert.match(client.getInstructions(), /Setup health is degraded \(LOW_MEMORY\)/);

    const created = (await client.callTool({
      name: 'scene_create',
      arguments: { recipe: { format: 'crucible.scene', schemaVersion: 1, geometries: [{ id: 'g', type: 'box' }], materials: [{ id: 'm' }], nodes: [{ id: 'n', geometry: 'g', material: 'm' }] } },
    })).structuredContent;
    assert.deepEqual(created.setupWarnings.map(warning => warning.code), ['LOW_MEMORY']);

    const capabilitiesSecond = (await client.callTool({ name: 'scene_capabilities', arguments: {} })).structuredContent;
    assert.equal('setupWarnings' in capabilitiesSecond, false);

    const lookResult = await client.callTool({ name: 'scene_look', arguments: {} });
    assert.deepEqual(lookResult.structuredContent.setupWarnings.map(warning => warning.code), ['SOFTWARE_WEBGL_FALLBACK']);
    const textPayload = JSON.parse(lookResult.content.find(item => item.type === 'text').text);
    assert.deepEqual(textPayload.setupWarnings.map(warning => warning.code), ['SOFTWARE_WEBGL_FALLBACK']);

    const lookAgain = (await client.callTool({ name: 'scene_look', arguments: {} })).structuredContent;
    assert.equal('setupWarnings' in lookAgain, false);

    assert.equal(events[0].type, 'initialized');
    assert.equal(events[1].type, 'tool_call');
    assert.equal(events[1].toolName, 'scene_create');
    assert.equal(events.length, 2);
  } finally {
    await client.close();
    await server.close();
  }
});
